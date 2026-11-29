var assert = require('node:assert/strict');
var test = require('node:test');
var inventory = require('../lib/inventory');
var orders = require('../lib/orders');
var router = require('../routes/orders');
var store = require('../lib/store');

var placeOrder = router.stack.find(function (layer) {
  return layer.route.path === '/orders' && layer.route.methods.post;
}).route.stack[0].handle;

function submit(t, quantities, stock, reserved, product) {
  var db = {
    nextOrderId: 1001,
    orders: [],
    products: [Object.assign({
      id: 6, name: 'A2 Gir Cow Ghee 500ml', hsn: '0405', price: 450,
      stock: stock, reserved: reserved
    }, product)]
  };
  var read = t.mock.method(store, 'read', function () { return db; });
  var write = t.mock.method(store, 'write', function () {});
  var res = {
    status: function (code) { this.code = code; return this; },
    json: function (body) { this.body = body; }
  };

  placeOrder({ body: { items: quantities.map(function (qty) {
    return { id: db.products[0].id, qty: qty };
  }) } }, res);

  assert.equal(read.mock.callCount(), 1);
  return { res: res, db: db, writes: write.mock.callCount() };
}

test('checkout bills one unit when two are requested and sells the last unit', function (t) {
  var result = submit(t, [2], 1, 0);
  assert.equal(result.res.code, 201);
  assert.equal(result.res.body.items[0].qty, 1);
  assert.equal(result.res.body.total, 504);
  assert.deepEqual(result.res.body.stockAdjustments, [
    { id: 6, name: 'A2 Gir Cow Ghee 500ml', available: 1 }
  ]);
  assert.equal(result.db.products[0].stock, 0);
  assert.equal(result.writes, 1);
});

test('checkout sells the last unit when the cart already shows one', function (t) {
  var result = submit(t, [1], 1, 0);
  assert.equal(result.res.code, 201);
  assert.equal(result.res.body.stockAdjustments, undefined);
  assert.equal(result.db.products[0].stock, 0);
});

test('checkout sells the last Byadgi Chilli Powder packet without consuming wholesale holds', function (t) {
  var result = submit(t, [1], 4, 3, { id: 11, name: 'Byadgi Kashmiri Chilli Powder 500g' });
  assert.equal(result.res.code, 201);
  assert.equal(result.db.products[0].stock, 3);
  assert.equal(result.db.products[0].reserved, 3);
  assert.equal(inventory.getSellableStock(result.db.products[0]), 0);
});

test('checkout accepts the exact sellable quantity when more than one unit remains', function (t) {
  var result = submit(t, [4], 5, 1);
  assert.equal(result.res.code, 201);
  assert.equal(result.res.body.items[0].qty, 4);
  assert.equal(inventory.getSellableStock(result.db.products[0]), 0);
});

test('repeated lines use the same stock limit and leave reserved stock intact', function (t) {
  var result = submit(t, [1, 2], 3, 2);
  assert.equal(result.res.code, 201);
  assert.equal(result.res.body.items.length, 1);
  assert.equal(result.res.body.items[0].qty, 1);
  assert.equal(result.db.products[0].stock, 2);
  assert.equal(result.db.products[0].reserved, 2);
});

test('checkout still rejects orders with no sellable units', function (t) {
  var result = submit(t, [2], 1, 1);
  assert.equal(result.res.code, 409);
  assert.match(result.res.body.error, /0 sellable available/);
  assert.equal(result.db.products[0].stock, 1);
  assert.equal(result.writes, 0);
});

test('cancelling a pending order restores its physical stock once and preserves wholesale holds', function () {
  var db = {
    products: [{ id: 6, stock: 0 }, { id: 11, stock: 3, reserved: 3 }],
    orders: [{
      id: 1007, status: 'pending', items: [{ id: 6, qty: 1 }, { id: 11, qty: 1 }]
    }]
  };

  var result = orders.cancel(db, 1007);
  assert.equal(result.ok, true);
  assert.equal(result.order.status, 'cancelled');
  assert.deepEqual(db.products.map(inventory.getSellableStock), [1, 1]);
  assert.equal(db.products[1].reserved, 3);

  assert.equal(orders.cancel(db, 1007).ok, false);
  assert.deepEqual(db.products.map(inventory.getSellableStock), [1, 1]);
  assert.equal(db.products[1].reserved, 3);
});
