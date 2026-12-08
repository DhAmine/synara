/**
 * CustomAcpAdapter - user-configured ACP agent implementation of the generic provider contract.
 *
 * @module CustomAcpAdapter
 */
import { ServiceMap } from "effect";

import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "./ProviderAdapter.ts";

export interface CustomAcpAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "customAcp";
}

export class CustomAcpAdapter extends ServiceMap.Service<CustomAcpAdapter, CustomAcpAdapterShape>()(
  "synara/provider/Services/CustomAcpAdapter",
) {}
