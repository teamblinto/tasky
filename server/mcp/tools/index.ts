// Every tool an AI app can be given.
import type { ToolDef } from "../tool.ts";
import { MANAGE_TOOLS } from "./manage.ts";
import { NOTE_TOOLS } from "./notes.ts";
import { PLAN_TOOLS } from "./plan.ts";
import { READ_TOOLS } from "./read.ts";
import { TASK_TOOLS } from "./tasks.ts";

export const TOOLS: readonly ToolDef[] = [...READ_TOOLS, ...TASK_TOOLS, ...PLAN_TOOLS, ...NOTE_TOOLS, ...MANAGE_TOOLS];
