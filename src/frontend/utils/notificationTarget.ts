/**
 * Which workspace record a notification ("Đi tới xem ↗") points to: a coordination workflow (Phiếu phối hợp)
 * or a task (Công việc).
 *
 * Workflows (`workflow_requests`) and tasks (`company_tasks`) are numbered separately, so the bare number `37`
 * can be both workflow #37 and task #37. A notification about a workflow is therefore matched against workflows
 * only, never against tasks. When the workflow cannot be found (deleted, list not loaded yet) the result says so
 * instead of opening an unrelated task.
 */

export interface NotificationTargetInput {
  /** Id carried by the click (often the numeric row id). */
  id?: string;
  /** Code carried by the click (WF…, TSK…). */
  code?: string;
  /** Sub tab of the notification link: "workflows", "tasks"… */
  subTab?: string;
  title?: string;
  message?: string;
  /** The notification itself, when available. */
  notification?: {
    taskId?: string | number;
    workflowId?: string | number;
    workflowCode?: string;
    category?: string;
    link?: { subTab?: string; itemId?: string };
  } | null;
}

export type NotificationTarget<W, T> =
  | { kind: "workflow"; item: W }
  | { kind: "task"; item: T }
  /** The notification is about a workflow that is not in the list: never fall back to a task. */
  | { kind: "workflow-missing"; code: string }
  | { kind: "none" };

interface WorkflowLike {
  id?: string | number;
  workflow_code?: string | null;
  title?: string | null;
}
interface TaskLike {
  id?: string | number;
  task_code?: string | null;
  title?: string | null;
}

const CODE_RE = /\b((?:WF\d*|TSK|TASK)-[A-Z0-9-]+)\b/i;
const norm = (v: unknown) => String(v ?? "").trim();
const up = (v: unknown) => norm(v).toUpperCase();

export function resolveNotificationTarget<W extends WorkflowLike, T extends TaskLike>(
  input: NotificationTargetInput,
  workflows: W[],
  tasks: T[]
): NotificationTarget<W, T> {
  const n = input.notification ?? null;
  const subTab = norm(input.subTab || n?.link?.subTab);
  const text = `${norm(input.code)} ${norm(input.id)} ${norm(input.title)} ${norm(input.message)}`;
  const codeInText = up(text.match(CODE_RE)?.[1]);

  const wfCode = up(n?.workflowCode) || (/^WF/i.test(norm(input.code)) ? up(input.code) : "") || (/^WF/i.test(codeInText) ? codeInText : "");
  const wfId = norm(n?.workflowId);
  const taskId = norm(n?.taskId);
  const taskCode = /^(?:TSK|TASK)-/i.test(codeInText) ? codeInText : /^(?:TSK|TASK)-/i.test(norm(input.code)) ? up(input.code) : "";

  const isWorkflowNotice = Boolean(wfCode || wfId) || subTab === "workflows" || n?.category === "workflow";
  const isTaskNotice = !isWorkflowNotice && (Boolean(taskId || taskCode) || subTab === "tasks" || n?.category === "task");

  if (isWorkflowNotice) {
    const byCode = wfCode ? workflows.find((w) => up(w.workflow_code) === wfCode) : undefined;
    // the bare number is only trusted when it is the workflow id itself (never a task id)
    const id = wfId || (subTab === "workflows" ? norm(input.id) : "");
    const byId = !byCode && id ? workflows.find((w) => norm(w.id) === id || up(w.workflow_code) === up(id)) : undefined;
    const item = byCode || byId;
    if (item) return { kind: "workflow", item };
    return { kind: "workflow-missing", code: wfCode || id };
  }

  if (isTaskNotice) {
    const byCode = taskCode ? tasks.find((t) => up(t.task_code) === taskCode) : undefined;
    const id = taskId || norm(input.id);
    const byId = !byCode && id ? tasks.find((t) => norm(t.id) === id || up(t.task_code) === up(id)) : undefined;
    const item = byCode || byId;
    if (item) return { kind: "task", item };
  }

  return { kind: "none" };
}
