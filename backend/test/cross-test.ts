/**
 * Cross-test of every HTTP functionality against a running backend.
 *
 * Usage: cd backend && bun test/cross-test.ts
 *
 * Hits the API at BASE_URL (default http://localhost:3000/api/v1), which talks
 * to the database in .env. All rows it creates are prefixed "crosstest-" and
 * removed from the database at the end (and at the start, in case a previous
 * run died halfway). It never deletes or modifies rows it did not create,
 * except promoting its own test user to admin.
 */
import pg from 'pg';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000/api/v1';
const DB = process.env.DATABASE_URL;
if (!DB) throw new Error('DATABASE_URL is not set (run from backend/ so .env is loaded)');
const RUN = `crosstest-${Date.now().toString(36)}`;

type Session = { cookies: Map<string, string> };
const results: { name: string; ok: boolean; detail: string }[] = [];
const observations: string[] = [];

function check(name: string, cond: unknown, detail = ''): void {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}
function observe(msg: string): void {
  observations.push(msg);
  console.log(`NOTE  ${msg}`);
}
function section(name: string): void {
  console.log(`\n=== ${name} ===`);
}

function cookieHeader(s: Session): string {
  return [...s.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function api(
  path: string,
  opts: {
    method?: string;
    body?: unknown;
    raw?: BodyInit;
    session?: Session;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) body = opts.raw;
  else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (opts.session) headers.cookie = cookieHeader(opts.session);
  const res = await fetch(BASE + path, { method: opts.method ?? 'GET', headers, body });
  if (opts.session) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v === '') opts.session.cookies.delete(k);
      else opts.session.cookies.set(k, v);
    }
  }
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

// 1x1 transparent PNG
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082',
  'hex',
);

async function main(): Promise<void> {
  const db = new pg.Client({ connectionString: DB });
  await db.connect();

  // Remove leftovers from earlier runs of this script, if any.
  for (const q of [
    `delete from users where email like 'crosstest-%'`,
    `delete from products where name like 'crosstest-%'`,
    `delete from categories where name like 'crosstest-%'`,
    `delete from laptop_parts where name like 'crosstest-%'`,
  ]) await db.query(q);

  const anon: Session = { cookies: new Map() };
  const cust: Session = { cookies: new Map() };
  const admin: Session = { cookies: new Map() };
  const victim: Session = { cookies: new Map() };
  const other: Session = { cookies: new Map() };

  let custId = 0;
  let adminId = 0;
  let victimId = 0;
  let otherId = 0;
  let productId = 0;
  let categoryId = 0;

  section('health');
  {
    const r = await api('/');
    check('GET / (root)', r.status < 300, `got ${r.status}`);
    const h = await api('/health');
    check('GET /health', h.status < 300, `got ${h.status}`);
  }

  section('auth: register / validation');
  {
    const r = await api('/auth/register', {
      method: 'POST',
      session: cust,
      body: { name: 'Cross Test Customer', email: `${RUN}-cust@example.test`, password: 'secret123', phone: '0770', city: 'Erbil' },
    });
    check('POST /auth/register (customer)', r.status < 300, `got ${r.status}`);
    check('register sets access_token cookie', cust.cookies.has('access_token'));
    check('register sets refresh_token cookie', cust.cookies.has('refresh_token'));

    const dup = await api('/auth/register', {
      method: 'POST',
      body: { name: 'dup', email: `${RUN}-cust@example.test`, password: 'secret123' },
    });
    check('POST /auth/register duplicate email -> 400', dup.status === 400, `got ${dup.status}`);

    const bad = await api('/auth/register', { method: 'POST', body: { name: 'x', email: 'not-an-email', password: 'secret123' } });
    check('POST /auth/register bad email -> 400', bad.status === 400, `got ${bad.status}`);

    const extra = await api('/auth/register', { method: 'POST', body: { name: 'x', email: `${RUN}-extra@example.test`, password: 'secret123', role: 'admin' } });
    check('POST /auth/register unknown field -> 400 (strict)', extra.status === 400, `got ${extra.status}`);

    const me = await api('/auth/me', { session: cust });
    check('GET /auth/me', me.status < 300 && me.body?.user?.email === `${RUN}-cust@example.test`, `got ${me.status}`);
    check('GET /auth/me returns role user', me.body?.user?.role === 'user');
    check('GET /auth/me does not return password', me.body?.user && (me.body.user as any).password === undefined);
    custId = Number(me.body?.user?.id);
  }

  section('auth: login / refresh / logout');
  {
    const wrong = await api('/auth/login', { method: 'POST', body: { email: `${RUN}-cust@example.test`, password: 'wrong-pass' } });
    check('POST /auth/login wrong password -> 401', wrong.status === 401, `got ${wrong.status}`);

    const ok = await api('/auth/login', { method: 'POST', session: cust, body: { email: `${RUN}-cust@example.test`, password: 'secret123' } });
    check('POST /auth/login', ok.status < 300, `got ${ok.status}`);

    const refreshed = await api('/auth/refresh', { session: cust });
    check('GET /auth/refresh', refreshed.status < 300, `got ${refreshed.status}`);

    const saved = cust.cookies.get('refresh_token');
    cust.cookies.set('refresh_token', 'garbage.token');
    const badRefresh = await api('/auth/refresh', { session: cust });
    check('GET /auth/refresh garbage token -> 401', badRefresh.status === 401, `got ${badRefresh.status}`);
    cust.cookies.set('refresh_token', saved!);

    const out = await api('/auth/logout', { method: 'POST', session: cust });
    check('POST /auth/logout', out.status < 300, `got ${out.status}`);
    const after = await api('/auth/me', { session: cust });
    check('GET /auth/me after logout -> 401', after.status === 401, `got ${after.status}`);
    const noCookie = await api('/auth/me');
    check('GET /auth/me without cookie -> 401', noCookie.status === 401, `got ${noCookie.status}`);

    await api('/auth/login', { method: 'POST', session: cust, body: { email: `${RUN}-cust@example.test`, password: 'secret123' } });
  }

  section('auth: change password');
  {
    const wrongOld = await api('/auth/change-password', { method: 'POST', session: cust, body: { oldPassword: 'nope', newPassword: 'newsecret123' } });
    check('POST /auth/change-password wrong old -> 401', wrongOld.status === 401, `got ${wrongOld.status}`);
    const short = await api('/auth/change-password', { method: 'POST', session: cust, body: { oldPassword: 'secret123', newPassword: 'x' } });
    check('POST /auth/change-password short new -> 400', short.status === 400, `got ${short.status}`);
    const ok = await api('/auth/change-password', { method: 'POST', session: cust, body: { oldPassword: 'secret123', newPassword: 'newsecret123' } });
    check('POST /auth/change-password', ok.status < 300, `got ${ok.status}`);
    const oldLogin = await api('/auth/login', { method: 'POST', body: { email: `${RUN}-cust@example.test`, password: 'secret123' } });
    check('login with old password -> 401', oldLogin.status === 401, `got ${oldLogin.status}`);
    const newLogin = await api('/auth/login', { method: 'POST', session: cust, body: { email: `${RUN}-cust@example.test`, password: 'newsecret123' } });
    check('login with new password', newLogin.status < 300, `got ${newLogin.status}`);
  }

  section('users (admin) + role guard');
  {
    const regAdmin = await api('/auth/register', { method: 'POST', body: { name: 'Cross Test Admin', email: `${RUN}-admin@example.test`, password: 'secret123' } });
    check('register admin candidate', regAdmin.status < 300, `got ${regAdmin.status}`);
    await db.query(`update users set role='admin' where email=$1`, [`${RUN}-admin@example.test`]);
    const login = await api('/auth/login', { method: 'POST', session: admin, body: { email: `${RUN}-admin@example.test`, password: 'secret123' } });
    check('login admin', login.status < 300, `got ${login.status}`);
    const me = await api('/auth/me', { session: admin });
    check('admin token has role admin', me.body?.user?.role === 'admin');
    adminId = Number(me.body?.user?.id);

    const regVictim = await api('/auth/register', { method: 'POST', session: victim, body: { name: 'Cross Test Victim', email: `${RUN}-victim@example.test`, password: 'secret123' } });
    check('register victim', regVictim.status < 300, `got ${regVictim.status}`);
    victimId = Number((await api('/auth/me', { session: victim })).body?.user?.id);

    const regOther = await api('/auth/register', { method: 'POST', session: other, body: { name: 'Cross Test Other', email: `${RUN}-other@example.test`, password: 'secret123' } });
    check('register other customer', regOther.status < 300, `got ${regOther.status}`);
    otherId = Number((await api('/auth/me', { session: other })).body?.user?.id);

    const anonList = await api('/users');
    check('GET /users anon -> 401', anonList.status === 401, `got ${anonList.status}`);
    const custList = await api('/users', { session: cust });
    check('GET /users customer -> 403', custList.status === 403, `got ${custList.status}`);
    const adminList = await api('/users', { session: admin });
    check('GET /users admin', adminList.status < 300, `got ${adminList.status}`);
    check('GET /users does not leak password', Array.isArray(adminList.body?.users) && adminList.body.users.every((u: any) => u.password === undefined));

    const one = await api(`/users/${victimId}`, { session: admin });
    check('GET /users/:id', one.status < 300 && one.body?.user?.id === victimId, `got ${one.status}`);
    const missing = await api('/users/999999999', { session: admin });
    check('GET /users/:id missing -> 404', missing.status === 404, `got ${missing.status}`);

    const patch = await api(`/users/${victimId}`, { method: 'PATCH', session: admin, body: { city: 'Sulaymaniyah' } });
    check('PATCH /users/:id', patch.status < 300, `got ${patch.status}`);
    check('PATCH /users/:id persisted', (await api(`/users/${victimId}`, { session: admin })).body?.user?.city === 'Sulaymaniyah');

    const role = await api(`/users/role/${victimId}`, { method: 'PATCH', session: admin, body: { role: 'admin' } });
    check('PATCH /users/role/:id', role.status < 300, `got ${role.status}`);
    const roleBack = await api(`/users/role/${victimId}`, { method: 'PATCH', session: admin, body: { role: 'user' } });
    check('PATCH /users/role/:id back to user', roleBack.status < 300, `got ${roleBack.status}`);
    const badRole = await api(`/users/role/${victimId}`, { method: 'PATCH', session: admin, body: { role: 'root' } });
    check('PATCH /users/role/:id invalid role -> 400', badRole.status === 400, `got ${badRole.status}`);

    const resetCust = await api('/auth/reset-password', { method: 'POST', session: cust, body: { email: `${RUN}-victim@example.test`, oldPassword: 'secret123', newPassword: 'reset123' } });
    check('POST /auth/reset-password customer -> 403', resetCust.status === 403, `got ${resetCust.status}`);
    const resetAdmin = await api('/auth/reset-password', { method: 'POST', session: admin, body: { email: `${RUN}-victim@example.test`, oldPassword: 'secret123', newPassword: 'reset123' } });
    check('POST /auth/reset-password admin', resetAdmin.status < 300, `got ${resetAdmin.status}`);
    const victimLogin = await api('/auth/login', { method: 'POST', body: { email: `${RUN}-victim@example.test`, password: 'reset123' } });
    check('victim login with reset password', victimLogin.status < 300, `got ${victimLogin.status}`);

    const del = await api(`/users/${victimId}`, { method: 'DELETE', session: admin });
    check('DELETE /users/:id', del.status < 300, `got ${del.status}`);
    const gone = await api(`/users/${victimId}`, { session: admin });
    check('GET deleted user -> 404', gone.status === 404, `got ${gone.status}`);
  }

  section('token forged with the old default JWT secret');
  {
    const crypto = await import('node:crypto');
    const exp = Math.floor(Date.now() / 1000) + 600;
    const body = Buffer.from(JSON.stringify({ sub: custId, role: 'admin', exp })).toString('base64url');
    const sig = crypto.createHmac('sha256', 'dev-secret').update(body).digest('base64url');
    const r = await api('/users', { headers: { cookie: `access_token=${body}.${sig}` } });
    check('forged admin token is rejected', r.status === 401, `got ${r.status}`);
  }

  section('categories');
  {
    const anon = await api('/categories', { method: 'POST', body: { name: `${RUN}-cat` } });
    check('POST /categories anon -> 401', anon.status === 401, `got ${anon.status}`);
    const custTry = await api('/categories', { method: 'POST', session: cust, body: { name: `${RUN}-cat` } });
    check('POST /categories customer -> 403', custTry.status === 403, `got ${custTry.status}`);
    const ok = await api('/categories', { method: 'POST', session: admin, body: { name: `${RUN}-cat` } });
    check('POST /categories admin', ok.status < 300, `got ${ok.status}`);

    const list = await api('/categories');
    check('GET /categories', list.status < 300 && Array.isArray(list.body?.categories));
    const cat = (list.body?.categories ?? []).find((c: any) => c.name === `${RUN}-cat`);
    check('created category appears in list', !!cat);
    categoryId = Number(cat?.id);

    const one = await api(`/categories/${categoryId}`);
    check('GET /categories/:id', one.status < 300 && one.body?.categories?.[0]?.name === `${RUN}-cat`, `got ${one.status}`);
    const missing = await api('/categories/999999999');
    check('GET /categories/:id missing -> 404', missing.status === 404, `got ${missing.status}`);

    const dup = await api('/categories', { method: 'POST', session: admin, body: { name: `${RUN}-cat` } });
    check('POST /categories duplicate name -> 409', dup.status === 409, `got ${dup.status}`);

    const patch = await api(`/categories/${categoryId}`, { method: 'PATCH', session: admin, body: { name: `${RUN}-cat2` } });
    check('PATCH /categories/:id', patch.status < 300, `got ${patch.status}`);
    check('PATCH /categories/:id persisted', (await api(`/categories/${categoryId}`)).body?.categories?.[0]?.name === `${RUN}-cat2`);
  }

  section('products');
  {
    const anon = await api('/products', { method: 'POST', body: { name: `${RUN}-prod`, price: 100 } });
    check('POST /products anon -> 401', anon.status === 401, `got ${anon.status}`);
    const custTry = await api('/products', { method: 'POST', session: cust, body: { name: `${RUN}-prod`, price: 100 } });
    check('POST /products customer -> 403', custTry.status === 403, `got ${custTry.status}`);
    const ok = await api('/products', { method: 'POST', session: admin, body: { name: `${RUN}-prod`, price: 100, categoryId, description: 'cross test', ram: '8GB', rom: '256GB', year: 2024 } });
    check('POST /products admin', ok.status < 300, `got ${ok.status}`);

    const list = await api('/products');
    check('GET /products', list.status < 300 && Array.isArray(list.body?.products));
    const mine = (list.body?.products ?? []).find((p: any) => p.name === `${RUN}-prod`);
    check('created product appears in list', !!mine);
    productId = Number(mine?.id);

    const byCat = await api(`/products?categoryId=${categoryId}`);
    check('GET /products?categoryId filter', byCat.status < 300 && byCat.body?.products?.every((p: any) => p.categoryId === categoryId), `got ${byCat.status}`);
    const byName = await api(`/products?name=${RUN}-prod`);
    check('GET /products?name filter', byName.status < 300 && byName.body?.products?.length === 1, `got ${byName.body?.products?.length}`);
    const badQuery = await api('/products?bogus=1');
    check('GET /products unknown query field -> 400 (strict)', badQuery.status === 400, `got ${badQuery.status}`);

    const one = await api(`/products/${productId}`);
    check('GET /products/:id', one.status < 300 && one.body?.id === productId, `got ${one.status}`);
    const badId = await api('/products/abc');
    check('GET /products/abc -> 400', badId.status === 400, `got ${badId.status}`);
    const missing = await api('/products/999999999');
    check('GET /products/:id missing -> 404', missing.status === 404, `got ${missing.status}`);

    const patchCust = await api(`/products/${productId}`, { method: 'PATCH', session: cust, body: { price: 150 } });
    check('PATCH /products/:id customer -> 403', patchCust.status === 403, `got ${patchCust.status}`);
    const patch = await api(`/products/${productId}`, { method: 'PATCH', session: admin, body: { price: 150 } });
    check('PATCH /products/:id admin', patch.status < 300 && patch.body?.price === '150.00', `got ${patch.status}`);

    const fd = new FormData();
    fd.append('name', `${RUN}-img`);
    fd.append('price', '10');
    fd.append('image', new Blob([PNG], { type: 'image/png' }), 'test.png');
    const up = await api('/products', { method: 'POST', raw: fd, session: admin });
    check('POST /products with image upload', up.status < 300, `got ${up.status}`);
    const imgList = await api(`/products?name=${RUN}-img`);
    const img = imgList.body?.products?.[0];
    check('uploaded product has imageUrl', typeof img?.imageUrl === 'string' && img.imageUrl.length > 0, String(img?.imageUrl));
    const media = await api(String(img?.imageUrl));
    check('GET /media/:name serves uploaded image', media.status === 200, `got ${media.status}`);
    if (img?.id) await api(`/products/${img.id}`, { method: 'DELETE', session: admin });
  }

  section('reviews');
  {
    const anon = await api('/reviews', { method: 'POST', body: { productId, review: 'x', rating: 4 } });
    check('POST /reviews anon -> 401', anon.status === 401, `got ${anon.status}`);
    const ok = await api('/reviews', { method: 'POST', session: cust, body: { productId, review: 'great laptop', rating: 4 } });
    check('POST /reviews', ok.status < 300, `got ${ok.status}`);

    const byProduct = await api(`/reviews/product/${productId}`);
    check('GET /reviews/product/:productId', byProduct.status < 300 && byProduct.body?.reviews?.length === 1, `got ${byProduct.body?.reviews?.length}`);
    const prod = await api(`/products/${productId}`);
    check('product avgRating recalculated', prod.body?.avgRating === '4.0' && prod.body?.ratingCount === 1, `avg ${prod.body?.avgRating} count ${prod.body?.ratingCount}`);

    const upsert = await api('/reviews', { method: 'POST', session: cust, body: { productId, review: 'actually 5', rating: 5 } });
    check('POST /reviews same user+product updates', upsert.status < 300, `got ${upsert.status}`);
    const prod2 = await api(`/products/${productId}`);
    check('avgRating after update', prod2.body?.avgRating === '5.0' && prod2.body?.ratingCount === 1, `avg ${prod2.body?.avgRating}`);
    const badRating = await api('/reviews', { method: 'POST', session: cust, body: { productId, review: 'x', rating: 6 } });
    check('POST /reviews rating 6 -> 400', badRating.status === 400, `got ${badRating.status}`);

    const all = await api('/reviews');
    check('GET /reviews', all.status < 300 && Array.isArray(all.body?.reviews));
    const review = (all.body?.reviews ?? []).find((r: any) => r.productId === productId && r.userId === custId);
    const one = await api(`/reviews/${review?.id}`);
    check('GET /reviews/:id', one.status < 300, `got ${one.status}`);

    const patchOther = await api(`/reviews/${review?.id}`, { method: 'PATCH', session: other, body: { review: 'hijacked' } });
    check('PATCH another user\'s review -> 403', patchOther.status === 403, `got ${patchOther.status}`);
    const delOther = await api(`/reviews/${review?.id}`, { method: 'DELETE', session: other });
    check('DELETE another user\'s review -> 403', delOther.status === 403, `got ${delOther.status}`);
    const patchAdmin = await api(`/reviews/${review?.id}`, { method: 'PATCH', session: admin, body: { review: 'moderated' } });
    check('PATCH review as admin', patchAdmin.status < 300, `got ${patchAdmin.status}`);

    const patch = await api(`/reviews/${review?.id}`, { method: 'PATCH', session: cust, body: { review: 'edited review' } });
    check('PATCH /reviews/:id (owner)', patch.status < 300, `got ${patch.status}`);
    const badPatch = await api(`/reviews/${review?.id}`, { method: 'PATCH', session: cust, body: { rating: 0 } });
    check('PATCH /reviews/:id rating 0 -> 400', badPatch.status === 400, `got ${badPatch.status}`);
    const del = await api(`/reviews/${review?.id}`, { method: 'DELETE', session: cust });
    check('DELETE /reviews/:id (owner)', del.status < 300, `got ${del.status}`);
    const prod3 = await api(`/products/${productId}`);
    check('ratingCount back to 0 after delete', prod3.body?.ratingCount === 0, `count ${prod3.body?.ratingCount}`);
  }

  section('cart');
  {
    const anon = await api('/cart');
    check('GET /cart anon -> 401', anon.status === 401, `got ${anon.status}`);
    const cart = await api('/cart', { session: cust });
    check('GET /cart creates active cart', cart.status < 300 && cart.body?.cart?.status === 'active', `got ${cart.status}`);

    const add = await api('/cart/items', { method: 'POST', session: cust, body: { productId, quantity: 1 } });
    check('POST /cart/items', add.status < 300 && add.body?.items?.length === 1, `got ${add.status}`);
    const add2 = await api('/cart/items', { method: 'POST', session: cust, body: { productId, quantity: 2 } });
    check('POST /cart/items adds quantity', add2.body?.items?.[0]?.quantity === 3, `qty ${add2.body?.items?.[0]?.quantity}`);
    const addBad = await api('/cart/items', { method: 'POST', session: cust, body: { productId: 999999999 } });
    check('POST /cart/items unknown product -> 404', addBad.status === 404, `got ${addBad.status}`);
    const addZero = await api('/cart/items', { method: 'POST', session: cust, body: { productId, quantity: 0 } });
    check('POST /cart/items quantity 0 -> 400', addZero.status === 400, `got ${addZero.status}`);

    const set2 = await api(`/cart/items/${productId}`, { method: 'PATCH', session: cust, body: { quantity: 2 } });
    check('PATCH /cart/items/:productId', set2.body?.items?.[0]?.quantity === 2, `qty ${set2.body?.items?.[0]?.quantity}`);
    const set0 = await api(`/cart/items/${productId}`, { method: 'PATCH', session: cust, body: { quantity: 0 } });
    check('PATCH /cart/items quantity 0 removes', set0.body?.items?.length === 0, `items ${set0.body?.items?.length}`);
    const badParam = await api('/cart/items/abc', { method: 'PATCH', session: cust, body: { quantity: 1 } });
    check('PATCH /cart/items/abc -> 400', badParam.status === 400, `got ${badParam.status}`);

    await api('/cart/items', { method: 'POST', session: cust, body: { productId, quantity: 1 } });
    const rm = await api(`/cart/items/${productId}`, { method: 'DELETE', session: cust });
    check('DELETE /cart/items/:productId', rm.status < 300 && rm.body?.items?.length === 0, `got ${rm.status}`);

    await api('/cart/items', { method: 'POST', session: cust, body: { productId, quantity: 1 } });
    const checkout = await api('/cart/checkout', { method: 'POST', session: cust });
    check('POST /cart/checkout', checkout.status < 300 && checkout.body?.status === 'ok' && typeof checkout.body?.cartId === 'number', `got ${checkout.status}`);
    const after = await api('/cart', { session: cust });
    check('GET /cart after checkout gives new active cart', after.body?.cart?.status === 'active' && after.body?.cart?.id !== checkout.body?.cartId);
    const emptyCheckout = await api('/cart/checkout', { method: 'POST', session: cust });
    check('POST /cart/checkout empty -> 400', emptyCheckout.status === 400, `got ${emptyCheckout.status}`);
    const clear = await api('/cart', { method: 'DELETE', session: cust });
    check('DELETE /cart clears', clear.status < 300 && clear.body?.items?.length === 0, `got ${clear.status}`);
  }

  section('orders');
  {
    const anon = await api('/orders');
    check('GET /orders anon -> 401', anon.status === 401, `got ${anon.status}`);
    const create = await api('/orders', { method: 'POST', session: cust, body: { userId: custId, productsIds: [productId] } });
    check('POST /orders', create.status < 300, `got ${create.status}`);

    const list = await api('/orders', { session: cust });
    check('GET /orders', list.status < 300 && Array.isArray(list.body?.orders));
    check('GET /orders customer sees only own carts', list.body?.orders?.every((o: any) => o.userId === custId));
    const mine = (list.body?.orders ?? []).find((o: any) => o.userId === custId && Array.isArray(o.productsIds) && o.productsIds.includes(productId));
    check('created order appears', !!mine);
    const orderId = Number(mine?.id);

    const otherList = await api('/orders', { session: other });
    check('GET /orders other customer does not see my carts', otherList.body?.orders?.every((o: any) => o.userId !== custId));
    const adminList = await api('/orders', { session: admin });
    check('GET /orders admin sees all carts', adminList.body?.orders?.some((o: any) => o.userId === custId));

    const one = await api(`/orders/${orderId}`, { session: cust });
    check('GET /orders/:id', one.status < 300 && one.body?.order?.id === orderId, `got ${one.status}`);
    const otherOne = await api(`/orders/${orderId}`, { session: other });
    check('GET /orders/:id other customer -> 403', otherOne.status === 403, `got ${otherOne.status}`);
    const adminOne = await api(`/orders/${orderId}`, { session: admin });
    check('GET /orders/:id admin', adminOne.status < 300, `got ${adminOne.status}`);
    const missing = await api('/orders/999999999', { session: cust });
    check('GET /orders/:id missing -> 404', missing.status === 404, `got ${missing.status}`);

    const otherPatch = await api(`/orders/${orderId}`, { method: 'PATCH', session: other, body: { status: 'completed' } });
    check('PATCH /orders/:id other customer -> 403', otherPatch.status === 403, `got ${otherPatch.status}`);
    const patch = await api(`/orders/${orderId}`, { method: 'PATCH', session: cust, body: { status: 'completed' } });
    check('PATCH /orders/:id', patch.status < 300, `got ${patch.status}`);
    check('PATCH /orders/:id persisted', (await api(`/orders/${orderId}`, { session: cust })).body?.order?.status === 'completed');
    const badStatus = await api(`/orders/${orderId}`, { method: 'PATCH', session: cust, body: { status: 'bogus' } });
    check('PATCH /orders/:id bad status -> 400', badStatus.status === 400, `got ${badStatus.status}`);

    const received = await api(`/orders/${orderId}/revicved`, { method: 'POST', session: cust });
    check('POST /orders/:id/revicved', received.status < 300, `got ${received.status}`);

    const otherDel = await api(`/orders/${orderId}`, { method: 'DELETE', session: other });
    check('DELETE /orders/:id other customer -> 403', otherDel.status === 403, `got ${otherDel.status}`);
    const del = await api(`/orders/${orderId}`, { method: 'DELETE', session: cust });
    check('DELETE /orders/:id', del.status < 300, `got ${del.status}`);
    check('GET deleted order -> 404', (await api(`/orders/${orderId}`, { session: cust })).status === 404);
    check('DELETE order again -> 404', (await api(`/orders/${orderId}`, { method: 'DELETE', session: cust })).status === 404);
  }

  section('shipping + payment');
  {
    // one cart to hang shipping and payments on
    await api('/orders', { method: 'POST', session: cust, body: { userId: custId, productsIds: [productId], status: 'checked_out' } });
    const orders = await api('/orders', { session: cust });
    const cartId = Number((orders.body?.orders ?? []).filter((o: any) => o.userId === custId && o.status === 'checked_out').pop()?.id);

    const anonShip = await api('/shipping');
    check('GET /shipping anon -> 401', anonShip.status === 401, `got ${anonShip.status}`);
    const otherShip = await api('/shipping', { method: 'POST', session: other, body: { orderId: cartId, userId: otherId, phone: '0770', city: 'Erbil', address: 'Street 1', price: 5 } });
    check('POST /shipping for another user\'s cart -> 403', otherShip.status === 403, `got ${otherShip.status}`);
    const createShip = await api('/shipping', { method: 'POST', session: cust, body: { orderId: cartId, userId: custId, phone: '0770', city: 'Erbil', address: 'Street 1', price: 5 } });
    check('POST /shipping', createShip.status < 300, `got ${createShip.status}`);

    const shipList = await api('/shipping', { session: cust });
    check('GET /shipping', shipList.status < 300 && Array.isArray(shipList.body?.shippings));
    check('GET /shipping customer sees only own', shipList.body?.shippings?.every((s: any) => s.userId === custId));
    const otherShips = await api('/shipping', { session: other });
    check('GET /shipping other customer does not see mine', otherShips.body?.shippings?.every((s: any) => s.userId === otherId));
    const adminShips = await api('/shipping', { session: admin });
    check('GET /shipping admin sees all', adminShips.body?.shippings?.some((s: any) => s.userId === custId), `status ${adminShips.status} n=${adminShips.body?.shippings?.length}`);
    const ship = (shipList.body?.shippings ?? []).find((s: any) => s.cartId === cartId);
    const shippingId = Number(ship?.id);
    check('created shipping appears', !!ship);

    const oneShip = await api(`/shipping/${shippingId}`, { session: cust });
    check('GET /shipping/:id', oneShip.status < 300 && oneShip.body?.shipping?.orderId === cartId, `got ${oneShip.status}`);
    const otherShipOne = await api(`/shipping/${shippingId}`, { session: other });
    check('GET /shipping/:id other customer -> 403', otherShipOne.status === 403, `got ${otherShipOne.status}`);
    const status = await api(`/shipping/${shippingId}/status`, { session: cust });
    check('GET /shipping/:id/status', status.status < 300 && status.body?.status === 'pending', `got ${status.body?.status}`);
    const patchShip = await api(`/shipping/${shippingId}`, { method: 'PATCH', session: cust, body: { status: 'approved', city: 'Duhok' } });
    check('PATCH /shipping/:id', patchShip.status < 300, `got ${patchShip.status}`);
    const patchShipOther = await api(`/shipping/${shippingId}`, { method: 'PATCH', session: other, body: { city: 'Mosul' } });
    check('PATCH /shipping/:id other customer -> 403', patchShipOther.status === 403, `got ${patchShipOther.status}`);
    const afterShip = await api(`/shipping/${shippingId}`, { session: cust });
    check('PATCH /shipping/:id persisted', afterShip.body?.shipping?.city === 'Duhok' && afterShip.body?.shipping?.status === 'approved');
    check('GET /shipping/:id missing -> 404', (await api('/shipping/999999999', { session: cust })).status === 404);

    const anonPay = await api('/payment');
    check('GET /payment anon -> 401', anonPay.status === 401, `got ${anonPay.status}`);

    const payOther = await api('/payment', { method: 'POST', session: other, body: { userId: otherId, orderId: cartId, shippingId, amount: 105, method: 'cash' } });
    check('POST /payment for another user\'s cart -> 403', payOther.status === 403, `got ${payOther.status}`);
    const payCash = await api('/payment', { method: 'POST', session: cust, body: { userId: custId, orderId: cartId, shippingId, amount: 105, method: 'cash' } });
    check('POST /payment cash', payCash.status < 300, `got ${payCash.status}`);
    const payBank = await api('/payment', { method: 'POST', session: cust, body: { userId: custId, orderId: cartId, shippingId, amount: 105, method: 'bank', bankAccountNumber: 'NL00TEST' } });
    check('POST /payment bank', payBank.status < 300, `got ${payBank.status}`);
    const payCard = await api('/payment', { method: 'POST', session: cust, body: { userId: custId, orderId: cartId, shippingId, amount: 105, method: 'card', cardNumber: '4242424242424242', cvv: '123', expiry: '12/30' } });
    check('POST /payment card', payCard.status < 300, `got ${payCard.status}`);
    const badMethod = await api('/payment', { method: 'POST', session: cust, body: { userId: custId, orderId: cartId, shippingId, amount: 105, method: 'bitcoin' } });
    check('POST /payment bad method -> 400', badMethod.status === 400, `got ${badMethod.status}`);

    const payList = await api('/payment', { session: cust });
    check('GET /payment', payList.status < 300 && Array.isArray(payList.body?.payment));
    check('GET /payment customer sees only own', payList.body?.payment?.every((p: any) => p.userId === custId));
    const otherPays = await api('/payment', { session: other });
    check('GET /payment other customer does not see mine', otherPays.body?.payment?.every((p: any) => p.userId !== custId));
    const adminPays = await api('/payment', { session: admin });
    check('GET /payment admin sees all', adminPays.body?.payment?.some((p: any) => p.userId === custId));
    const methods = new Set((payList.body?.payment ?? []).filter((p: any) => p.orderId === cartId).map((p: any) => p.method));
    check('GET /payment detects cash/bank/card', ['cash', 'bank', 'card'].every((m) => methods.has(m)), [...methods].join(','));
    const payOne = (payList.body?.payment ?? []).find((p: any) => p.orderId === cartId && p.method === 'card');
    const onePay = await api(`/payment/${payOne?.id}`, { session: cust });
    check('GET /payment/:id', onePay.status < 300 && onePay.body?.payment?.method === 'card', `got ${onePay.status}`);
    const otherPayOne = await api(`/payment/${payOne?.id}`, { session: other });
    check('GET /payment/:id other customer -> 403', otherPayOne.status === 403, `got ${otherPayOne.status}`);
    check('GET /payment/:id missing -> 404', (await api('/payment/999999999', { session: cust })).status === 404);

    const delShip = await api(`/shipping/${shippingId}`, { method: 'DELETE', session: cust });
    check('DELETE /shipping/:id cascades payments', delShip.status < 300, `got ${delShip.status}`);
    check('GET /payment/:id after shipping delete -> 404', (await api(`/payment/${payOne?.id}`, { session: cust })).status === 404);

    // clean the cart itself
    await api(`/orders/${cartId}`, { method: 'DELETE', session: cust });
  }

  section('parts');
  {
    const anon = await api('/parts', { method: 'POST', body: { name: `${RUN}-part`, type: 'ram', price: 50 } });
    check('POST /parts anon -> 401', anon.status === 401, `got ${anon.status}`);
    const custTry = await api('/parts', { method: 'POST', session: cust, body: { name: `${RUN}-part`, type: 'ram', price: 50 } });
    check('POST /parts customer -> 403', custTry.status === 403, `got ${custTry.status}`);
    const ok = await api('/parts', { method: 'POST', session: admin, body: { name: `${RUN}-part`, type: 'ram', price: 50 } });
    check('POST /parts admin', ok.status < 300, `got ${ok.status}`);
    const badType = await api('/parts', { method: 'POST', session: admin, body: { name: `${RUN}-part`, type: 'cpu', price: 50 } });
    check('POST /parts bad type -> 400', badType.status === 400, `got ${badType.status}`);

    const list = await api('/parts');
    check('GET /parts', list.status < 300 && Array.isArray(list.body?.parts));
    const part = (list.body?.parts ?? []).find((p: any) => p.name === `${RUN}-part`);
    check('created part appears', !!part);
    const one = await api(`/parts/${part?.id}`);
    check('GET /parts/:id', one.status < 300 && one.body?.name === `${RUN}-part`, `got ${one.status}`);
    const patch = await api(`/parts/${part?.id}`, { method: 'PATCH', session: admin, body: { price: 60 } });
    check('PATCH /parts/:id admin', patch.status < 300, `got ${patch.status}`);
    const patchCust = await api(`/parts/${part?.id}`, { method: 'PATCH', session: cust, body: { price: 1 } });
    check('PATCH /parts/:id customer -> 403', patchCust.status === 403, `got ${patchCust.status}`);
    const del = await api(`/parts/${part?.id}`, { method: 'DELETE', session: admin });
    check('DELETE /parts/:id admin', del.status < 300, `got ${del.status}`);
  }

  section('sold-laptops (trade-in)');
  {
    const base = { userId: custId, brand: 'Dell', model: 'XPS 13', year: 2022, ram: '16GB', rom: '512GB', romType: 'ssd', size: '13', cpu: 'i7', conditionRating: 4, price: 250 };
    const anon = await api('/sold-laptops', { method: 'POST', body: base });
    check('POST /sold-laptops anon -> 401', anon.status === 401, `got ${anon.status}`);
    const ok = await api('/sold-laptops', { method: 'POST', session: cust, body: base });
    check('POST /sold-laptops', ok.status < 300, `got ${ok.status}`);
    const missingField = await api('/sold-laptops', { method: 'POST', session: cust, body: { ...base, conditionRating: undefined } });
    check('POST /sold-laptops missing conditionRating -> 400', missingField.status === 400, `got ${missingField.status}`);

    const list = await api('/sold-laptops', { session: cust });
    check('GET /sold-laptops', list.status < 300 && Array.isArray(list.body?.soldLaptops));
    check('GET /sold-laptops customer sees only own', list.body?.soldLaptops?.every((s: any) => s.userId === custId));
    const otherList = await api('/sold-laptops', { session: other });
    check('GET /sold-laptops other customer does not see mine', otherList.body?.soldLaptops?.every((s: any) => s.userId !== custId));
    const adminList = await api('/sold-laptops', { session: admin });
    check('GET /sold-laptops admin sees all', adminList.body?.soldLaptops?.some((s: any) => s.userId === custId));
    const mine = (list.body?.soldLaptops ?? []).filter((s: any) => s.userId === custId && s.brand === 'Dell' && s.model === 'XPS 13').pop();
    const soldId = Number(mine?.id);
    check('created trade-in appears', !!mine);

    const one = await api(`/sold-laptops/${soldId}`, { session: cust });
    check('GET /sold-laptops/:id', one.status < 300 && one.body?.id === soldId, `got ${one.status}`);
    const otherOne = await api(`/sold-laptops/${soldId}`, { session: other });
    check('GET /sold-laptops/:id other customer -> 403', otherOne.status === 403, `got ${otherOne.status}`);
    const patchOther = await api(`/sold-laptops/${soldId}`, { method: 'PATCH', session: other, body: { price: 1 } });
    check('PATCH /sold-laptops/:id other customer -> 403', patchOther.status === 403, `got ${patchOther.status}`);
    const patch = await api(`/sold-laptops/${soldId}`, { method: 'PATCH', session: cust, body: { price: 300, batteryHealth: 80 } });
    check('PATCH /sold-laptops/:id (owner)', patch.status < 300, `got ${patch.status}`);
    const after = await api(`/sold-laptops/${soldId}`, { session: cust });
    check('PATCH persisted', after.body?.batteryHealth === 80);
    const st = await api(`/sold-laptops/${soldId}/status`, { method: 'PATCH', session: admin, body: { status: 'approved' } });
    check('PATCH /sold-laptops/:id/status (admin)', st.status < 300, `got ${st.status}`);
    check('status persisted', (await api(`/sold-laptops/${soldId}`, { session: cust })).body?.status === 'approved');
    const badSt = await api(`/sold-laptops/${soldId}/status`, { method: 'PATCH', session: admin, body: { status: 'lost' } });
    check('PATCH /sold-laptops/:id/status invalid -> 400', badSt.status === 400, `got ${badSt.status}`);
    const delOther = await api(`/sold-laptops/${soldId}`, { method: 'DELETE', session: other });
    check('DELETE /sold-laptops/:id other customer -> 403', delOther.status === 403, `got ${delOther.status}`);
    const del = await api(`/sold-laptops/${soldId}`, { method: 'DELETE', session: cust });
    check('DELETE /sold-laptops/:id (owner)', del.status < 300, `got ${del.status}`);
  }

  section('media');
  {
    check('GET /media/x.txt -> 400', (await api('/media/x.txt')).status === 400);
    check('GET /media/missing.png -> 404', (await api('/media/missing.png')).status === 404);
    const traversal = await api('/media/..%2F..%2Fetc%2Fpasswd');
    check('GET /media path traversal is not served', traversal.status === 400 || traversal.status === 404, `got ${traversal.status}`);
  }

  section('cleanup');
  {
    // remove this run's product + category through the API (also exercises DELETE)
    const delProd = await api(`/products/${productId}`, { method: 'DELETE', session: admin });
    check('DELETE /products/:id admin', delProd.status < 300, `got ${delProd.status}`);
    const delCat = await api(`/categories/${categoryId}`, { method: 'DELETE', session: admin });
    check('DELETE /categories/:id (admin)', delCat.status < 300, `got ${delCat.status}`);
    // remaining test rows directly from the database
    const users = await db.query(`delete from users where email like 'crosstest-%' returning id`);
    const prods = await db.query(`delete from products where name like 'crosstest-%' returning id`);
    const cats = await db.query(`delete from categories where name like 'crosstest-%' returning id`);
    const parts = await db.query(`delete from laptop_parts where name like 'crosstest-%' returning id`);
    console.log(`removed leftovers: ${users.rowCount} users, ${prods.rowCount} products, ${cats.rowCount} categories, ${parts.rowCount} parts`);
  }

  await db.end();

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n===== ${passed}/${results.length} checks passed, ${failed} failed =====`);
  if (failed) for (const f of results.filter((r) => !r.ok)) console.log(`FAILED: ${f.name} ${f.detail ? `[${f.detail}]` : ''}`);
  console.log(`\nObservations (${observations.length}):`);
  for (const o of observations) console.log(`- ${o}`);
  process.exit(failed ? 1 : 0);
}

await main();
