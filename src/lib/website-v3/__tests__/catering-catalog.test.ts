import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, type CateringService } from "../../api";
import { loadOptionalCateringServices } from "../catering-catalog";

test("optional catering returns an empty catalog when the plan lacks the feature", async () => {
  const services = await loadOptionalCateringServices(5, async () => {
    throw new ApiError(
      "This feature is not available on your plan",
      403,
      "upgrade_required",
    );
  });

  assert.deepEqual(services, []);
});

test("optional catering preserves a restaurant's available services", async () => {
  const expected = [{ id: 21, name: "Events" }] as CateringService[];
  const services = await loadOptionalCateringServices(5, async () => expected);

  assert.equal(services, expected);
});

test("denied catering access is distinct from a readable empty catalog", async () => {
  for (const message of ["insufficient permissions", "foody_module_required"]) {
    const services = await loadOptionalCateringServices(5, async () => {
      throw new ApiError(message, 403);
    });
    assert.equal(services, null);
  }
  assert.deepEqual(await loadOptionalCateringServices(5, async () => []), []);
});

test("restaurant access, session and unexpected failures still block loading", async () => {
  for (const failure of [
    new ApiError("forbidden", 403, "restaurant_access_denied"),
    new ApiError("insufficient permissions", 403, "restaurant_access_denied"),
    new ApiError("no access to restaurant", 403),
    new ApiError("insufficient permissions", 401),
    new ApiError("permission check failed", 500),
    new Error("network unavailable"),
  ]) {
    await assert.rejects(
      loadOptionalCateringServices(5, async () => { throw failure; }),
      (error: unknown) => error === failure,
    );
  }
});
