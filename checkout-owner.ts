import { JJ_CHECKOUT_PROVIDER_ID, type CheckoutOwner } from "./contracts";
import { environmentsAt, type Location, type ThreadDirectory } from "./workspace-threads";

const PROJECT_CHECKOUT_PROVIDER_ID = "project-checkout";

export async function otherCheckoutOwner(
  sdk: Pick<ThreadDirectory, "environments">,
  location: Location,
): Promise<CheckoutOwner | null> {
  for (const { id, environmentProviderId } of await environmentsAt(sdk, location)) {
    if (environmentProviderId === null || environmentProviderId === JJ_CHECKOUT_PROVIDER_ID) continue;
    return {
      environmentId: id,
      label: environmentProviderId === PROJECT_CHECKOUT_PROVIDER_ID ? "Project checkout" : environmentProviderId,
    };
  }
  return null;
}
