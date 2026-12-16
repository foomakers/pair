import { type Edge, type Step, type Workflow, type WorkflowError } from '../grammar'
import type { Configuration } from '../configuration/schema'
import { type WorkflowSource } from '../expand'
import { type KindFile } from '../kinds'
import { type ParamSources } from '../params'
import { type ResumeFacts } from './context-warnings'

/** What the validator asks of its caller: the package reads no skill directory and no adoption file itself. */
export interface ValidationDeps {
  readonly resolveWorkflow?: (name: string) => WorkflowSource | undefined
  readonly availableWorkflows?: readonly string[]
  /** Whether a skill of that name is installed. */
  readonly skillExists: (name: string) => boolean
  /** Resolve an implicit kind default for this installation, if it uses a different name. */
  readonly defaultSkillExists?: (name: string) => boolean
  /** Check the definition now and probe step skills after configuration selection. */
  readonly deferSkillProbe?: boolean
  /** The keys of the Custom Gate Registry. */
  readonly gateKeys: readonly string[]
  /** The targets of the Custom Gate Registry. */
  readonly gateTargets?: readonly string[]
  /** The text and path of `.pair/adoption/tech/kinds/<name>.yaml`, when it exists. */
  readonly projectKind?: (name: string) => KindFile | undefined
  /** The names of the files in `.pair/adoption/tech/kinds/`. */
  readonly projectKindNames?: readonly string[]
  /** Values for the workflow's `params`: `--param` and `--params-file`. */
  readonly params?: ParamSources
  /** The inputs the launch provides (`card`). */
  readonly launchInputs: readonly string[]
  /** The project root: files a workflow declares must stay inside it. */
  readonly projectRoot?: string
  /** The text of a file, or `undefined` when it does not exist. */
  readonly readFile?: (path: string) => string | undefined
  /** The host's prompt-safety check: every text of the file that reaches an agent passes it. */
  readonly isSafeText: (value: string) => boolean
  /** Whether the host can write escalation comments on the card, queried only when needed. */
  readonly canCommentOnCard?: boolean | (() => boolean)
  /** Effective engines and their resume capability, when already known by the host. */
  readonly resume?: ResumeFacts
}

export interface Validation {
  /** Present only when there is no error. */
  readonly workflow?: Workflow
  /** Every dependency edge of the workflow with its source; present only when there is no error. */
  readonly edges?: readonly Edge[]
  readonly errors: readonly WorkflowError[]
  /** Never refuse a workflow. */
  readonly warnings: readonly WorkflowError[]
  /** Uses the original source locations of expanded steps. */
  readonly checkSkills?: (context: WorkflowSkillContext) => WorkflowError[]
}

export type Check = (
  workflow: Workflow,
  step: Step,
  deps: ValidationDeps,
  path: readonly string[],
) => WorkflowError[]

export interface WorkflowSkillContext {
  readonly configuration?: Configuration | undefined
  readonly engine: string
  readonly skillExists: (name: string, engine: string) => boolean
  readonly defaultSkill: (name: string) => string | undefined
  readonly isSafeText: (value: string) => boolean
}

export type CheckStep = (step: Step, path: readonly string[]) => WorkflowError[]

export interface Scope {
  readonly workflow: Workflow
  readonly deps: ValidationDeps
  readonly available: Set<string>
  /** Outputs only a step with `when` produces: it may be skipped, so no later step may need them. */
  readonly optional: Set<string>
}
