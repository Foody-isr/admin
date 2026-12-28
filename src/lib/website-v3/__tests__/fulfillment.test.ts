import assert from "node:assert/strict";
import test from "node:test";
import { orderEntry, orderEntryFields, websiteOrderChoicesAvailable } from "../fulfillment";

test("the editor follows enabled services, imposed batches and the menu lock", () => {
  const batch = {pickup_enabled: false, delivery_enabled: true, batch_fulfillment_enabled: true, scheduling_enabled: true};
  assert.equal(websiteOrderChoicesAvailable(batch, {}), true);
  assert.equal(websiteOrderChoicesAvailable(batch, {lock_order_type:true}), true);
  assert.equal(websiteOrderChoicesAvailable({...batch, pickup_enabled: true}, {}), true);
  const scheduled = {...batch, batch_fulfillment_enabled: false};
  assert.equal(websiteOrderChoicesAvailable(scheduled, {}), true);
  assert.equal(websiteOrderChoicesAvailable(scheduled, {lock_order_type:true}), false);
  assert.equal(websiteOrderChoicesAvailable({...scheduled, scheduling_enabled:false}, {}), true);
  assert.equal(websiteOrderChoicesAvailable({...scheduled, delivery_enabled:false}, {}), false);
});

test("three exclusive entry choices keep old pages and degrade gracefully", () => {
  assert.equal(orderEntry({}), "modal");
  for (const format of ["choice", "menu", "modal"] as const) {
    const fields = orderEntryFields(format);
    assert.equal(orderEntry(fields), format);
    assert.equal(orderEntry(fields, false, false), "menu");
    assert.equal(orderEntry(fields, true, false), format === "modal" ? "modal" : "menu");
  }
  assert.equal(orderEntry({ choose_before_menu: true, prompt_on_entry: true }), "choice");
  assert.deepEqual(orderEntryFields("menu"), { choose_before_menu: false, prompt_on_entry: false });
});
