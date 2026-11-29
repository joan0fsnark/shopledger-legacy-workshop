var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var test = require('node:test');
var vm = require('node:vm');

var script = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');

function boot(protocol) {
  var requests = [];
  var elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  }
  element('recon-alert-text').textContent = 'Checking GST Reconciliation...';
  element('recon-summary-pill').textContent = 'Checking...';

  function Request() {}
  Request.prototype.open = function (method, url) { this.url = url; };
  Request.prototype.send = function () { requests.push(this); };
  vm.runInNewContext(script, {
    XMLHttpRequest: Request,
    window: { location: { protocol: protocol } },
    document: {
      getElementById: element,
      querySelector: element,
      querySelectorAll: function () { return []; }
    }
  });
  return { requests: requests, element: element };
}

function reconciliationRequest(ui) {
  return ui.requests.find(function (item) {
    return item.url === '/api/reports/gst-reconciliation';
  });
}

test('opening the HTML file displays a link to the local server', function () {
  var ui = boot('file:');
  assert.equal(reconciliationRequest(ui), undefined);
  assert.equal(ui.element('recon-summary-pill').textContent, 'Unavailable');
  assert.match(ui.element('#recon-table tbody').innerHTML, /href="http:\/\/localhost:3000\/"/);
});

test('network errors and timeouts replace the checking state with a retry message', function () {
  ['onerror', 'ontimeout'].forEach(function (event) {
    var ui = boot('http:');
    var request = reconciliationRequest(ui);
    assert.ok(request.timeout > 0);
    request[event]();
    assert.equal(ui.element('recon-alert-text').textContent, 'GST Reconciliation Unavailable');
    assert.match(ui.element('#recon-table tbody').innerHTML, /to retry/);
  });
});

test('a successful report shows the match count and percentage', function () {
  var ui = boot('http:');
  var request = reconciliationRequest(ui);
  request.status = 200;
  request.responseText = JSON.stringify({
    totalChecked: 4, mismatchCount: 1, totalDelta: 24.7, rows: []
  });
  request.onload();
  assert.equal(ui.element('recon-alert-text').textContent, '3 of 4 invoices matched (75%)');
  assert.equal(ui.element('recon-summary-pill').textContent, '3 of 4 invoices matched (75%) · Δ ₹24.70');
});
