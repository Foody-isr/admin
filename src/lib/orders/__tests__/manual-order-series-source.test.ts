import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const newOrderPage = readFileSync(
  join(process.cwd(), "src", "app", "[restaurantId]", "orders", "new", "page.tsx"),
  "utf8",
);

test("manual orders use the staff series for the carte, library, combo choices and checkout", () => {
  assert.match(newOrderPage, /getStaffBatchFulfillmentConfig\(restaurantId\)/);
  assert.match(newOrderPage, /getMenu\(restaurantId, selectedSeriesKey\)/);
  assert.match(newOrderPage, /listAllItems\(restaurantId, selectedSeriesKey\)/);
  assert.match(newOrderPage, /serieDate=\{selectedSeriesKey\}/);
  assert.match(newOrderPage, /defaultDate=\{selectedDay\}/);
  assert.match(newOrderPage, /batchConfig=\{fulfillmentBatchConfig\}/);
  assert.doesNotMatch(
    newOrderPage,
    /getBatchFulfillmentConfig/,
    "the internal creation page must not use the customer-facing series config",
  );
});
