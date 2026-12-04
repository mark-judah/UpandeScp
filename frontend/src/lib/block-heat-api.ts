import { call } from "@/lib/frappe";
import type { BlockHeat } from "@/lib/block-heat";

const M = "upande_scp.serverscripts.spray_plan_creator.open_field";

/** Where each block was scouted lately and what was found there: one call for every block. */
export const fetchBlockHeat = (blocks: string[], days = 30) =>
  call<Record<string, BlockHeat>>(`${M}.get_block_heat`, { blocks: JSON.stringify(blocks), days });
