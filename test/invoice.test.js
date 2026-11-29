var assert = require('node:assert/strict');
var test = require('node:test');
var invoice = require('../lib/invoice');
var orders = require('../lib/orders');
var pricing = require('../lib/pricing');
var reports = require('../lib/reports');

function recordBilledOrder(items, coupon) {
  var db = { orders: [], nextOrderId: 1001 };
  var totals = pricing.computeTotals(items, coupon);
  var order = orders.add(db, {
    date: '28/11/2026',
    items: items,
    coupon: coupon,
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  });

  return { db: db, order: order, totals: totals };
}

test('printed invoice matches the billed total and GST for a mixed-slab order with SAVE10', function () {
  var billed = recordBilledOrder([
    { name: 'Rice', hsn: '1006', price: 640, qty: 2 },
    { name: 'Butter', hsn: '0405', price: 260, qty: 3 }
  ], 'SAVE10');
  var html = invoice.render(billed.order);

  assert.equal(billed.order.total, 2056.12);
  assert.equal(billed.order.tax, 146.12);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹2056\.12/);
  assert.match(html, /Total GST\)<\/td><td[^>]*>₹146\.12/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice matches checkout for an undiscounted item at the default GST rate', function () {
  var billed = recordBilledOrder([{ name: 'Tea', price: 100, qty: 2 }]);
  var figures = invoice.computeInvoiceFigures(billed.order);

  assert.equal(billed.order.total, 236);
  assert.equal(figures.total, 236);
  assert.equal(figures.tax, 36);
  assert.equal(figures.cgst, 18);
  assert.equal(figures.sgst, 18);
  assert.equal(figures.rows[0].gstPercent, 18);
  assert.doesNotMatch(invoice.render(billed.order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation(billed.db).rows[0].matched, true);
});

test('invoice applies checkout HSN rates, capped discount, and GST split', function () {
  var billed = recordBilledOrder([
    { name: 'Rice', hsn: '1006', price: 1000, qty: 1 },
    { name: 'Ghee', hsn: '0405', price: 500, qty: 2 }
  ], 'SAVE10');
  var figures = invoice.computeInvoiceFigures(billed.order);

  assert.equal(billed.order.subtotal, 2000);
  assert.equal(billed.order.discount, 150);
  assert.equal(billed.order.tax, 157.25);
  assert.equal(billed.order.total, 2007.25);
  assert.deepEqual(billed.totals.lines.map(function (line) {
    return [line.gstPercent, line.discount, line.tax];
  }), [[5, 75, 46.25], [12, 75, 111]]);
  assert.deepEqual([billed.totals.cgst, billed.totals.sgst], [78.63, 78.62]);

  assert.equal(figures.subtotal, 2000);
  assert.equal(figures.discount, 150);
  assert.equal(figures.tax, 157.25);
  assert.equal(figures.total, 2007.25);
  assert.deepEqual([figures.cgst, figures.sgst], [78.63, 78.62]);
  assert.deepEqual(figures.rows.map(function (row) {
    return [row.gstPercent, row.lineTax];
  }), [[5, 46.25], [12, 111]]);

  var html = invoice.render(billed.order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹157\.25/);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹2007\.25/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);

  var reconciliation = reports.getGstReconciliation(billed.db);
  assert.equal(reconciliation.mismatchCount, 0);
  assert.equal(reconciliation.totalDelta, 0);
  assert.equal(reconciliation.rows[0].matched, true);
  assert.equal(reconciliation.rows[0].delta, 0);
});

test('invoice GST sums the same rounded line taxes as checkout', function () {
  var billed = recordBilledOrder([
    { name: 'First item', price: 0.03, qty: 1 },
    { name: 'Second item', price: 0.03, qty: 1 }
  ]);
  var figures = invoice.computeInvoiceFigures(billed.order);

  assert.equal(billed.order.tax, 0.02);
  assert.equal(billed.order.total, 0.08);
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0.01, 0.01]);
  assert.equal(figures.tax, 0.02);
  assert.equal(figures.total, 0.08);
});

test('reprinting a pre-HSN order preserves the flat GST that was billed', function () {
  var db = { orders: [{
    id: 1001,
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 118
  }] };
  var order = db.orders[0];
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.tax, 18);
  assert.equal(figures.total, 118);
  assert.equal(figures.rows[0].gstPercent, 18);
  assert.equal(figures.rows[0].lineTax, 18);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation(db).rows[0].matched, true);
});

test('reprinting a pre-HSN order preserves cart-level GST rounding across lines', function () {
  var order = {
    items: [
      { name: 'Rice', hsn: '1006', price: 10.98, qty: 1 },
      { name: 'Ghee', hsn: '0405', price: 10.98, qty: 1 }
    ],
    subtotal: 21.96,
    discount: 0,
    tax: 3.95,
    total: 25.91
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.tax, 3.95);
  assert.equal(figures.total, 25.91);
  assert.deepEqual(figures.rows.map(function (row) {
    return [row.gstPercent, row.lineTax];
  }), [[18, 1.98], [18, 1.97]]);
});

test('legacy line GST adds up to the billed GST for fractional prices', function () {
  var figures = invoice.computeInvoiceFigures({
    items: [
      { hsn: '1006', price: 0.025, qty: 1 },
      { hsn: '1006', price: 0.025, qty: 1 },
      { hsn: '1006', price: 0.025, qty: 1 }
    ],
    subtotal: 0.08,
    discount: 0,
    tax: 0.01,
    total: 0.09
  });

  assert.equal(figures.tax, 0.01);
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0, 0.01, 0]);
});

test('legacy GST uses the subtotal before storage rounding', function () {
  var figures = invoice.computeInvoiceFigures({
    items: [{ price: 0.025, qty: 1 }],
    subtotal: 0.03,
    discount: 0,
    tax: 0,
    total: 0.03
  });

  assert.equal(figures.tax, 0);
  assert.equal(figures.total, 0.03);
  assert.equal(figures.rows[0].lineTax, 0);
});

test('CURRENT BEHAVIOUR: a tax-only mismatch is reported without an invoice notice', function () {
  var db = { orders: [{
    id: 1001,
    items: [{ name: 'Tea', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 17,
    total: 118
  }] };
  var reconciliation = reports.getGstReconciliation(db);

  assert.equal(reconciliation.mismatchCount, 1);
  assert.equal(reconciliation.totalDelta, 0);
  assert.equal(reconciliation.rows[0].ledgerTax, 17);
  assert.equal(reconciliation.rows[0].invoiceTax, 18);
  assert.equal(reconciliation.rows[0].matched, false);
  assert.doesNotMatch(invoice.render(db.orders[0]), /Accountant Reconciliation Notice/);
});
