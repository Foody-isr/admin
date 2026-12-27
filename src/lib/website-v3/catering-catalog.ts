import {
  ApiError,
  listCateringServices,
  type CateringService,
} from "../api";

type CateringServiceLoader = (
  restaurantId: number,
) => Promise<CateringService[]>;

/** A null catalog means the editor cannot read the restaurant's services. */
export type CateringCatalog = CateringService[] | null;

/** Loads services for the editor while preserving restaurant and session errors. */
export async function loadOptionalCateringServices(
  restaurantId: number,
  load: CateringServiceLoader = listCateringServices,
): Promise<CateringCatalog> {
  try {
    return await load(restaurantId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      if (error.details === "upgrade_required") return [];
      // The role can change after the restaurant's permissions have loaded.
      if (!error.details && (error.message === "insufficient permissions" || error.message === "foody_module_required")) {
        return null;
      }
    }
    throw error;
  }
}
