import { type ParsedWorkflow } from '../grammar'
import { type RunDirectory } from './types'
import { parseWorkflow } from '../grammar/parse'

/** The Pair YAML edge of the engine: the one place source text becomes a plan. Everything else schedules a plan. */
export const parsePlan = (text: string, file: string): ParsedWorkflow =>
  parseWorkflow(text, file, true)

/** The plan a run starts from: the one the host holds, else the source text read. */
export const startPlan = (run: RunDirectory, text: string, file: string): ParsedWorkflow =>
  run.plan ? { workflow: run.plan, errors: [] } : parsePlan(text, file)
