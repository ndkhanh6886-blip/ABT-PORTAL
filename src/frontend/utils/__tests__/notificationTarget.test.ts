import { describe, expect, it } from "vitest";
import { resolveNotificationTarget } from "../notificationTarget";

const workflows = [
  { id: 12, workflow_code: "WF26-0012", title: "Đánh giá tính khả thi ứng dụng mới" },
  { id: 40, workflow_code: "WF26-0040", title: "Quy trình khác" },
];
const tasks = [
  { id: 37, task_code: "TSK-0037", title: "[Đánh giá DEMO] Strip 0.2 ml nắp liền hãng" },
  { id: 12, task_code: "TSK-0012", title: "Công việc số 12" },
];

describe("resolveNotificationTarget — Đi tới xem từ thông báo", () => {
  it("a workflow hand-over notice opens the workflow by its code, even when a task has the same number", () => {
    const r = resolveNotificationTarget(
      {
        id: "12",
        code: "WF26-0012",
        subTab: "workflows",
        title: "Bàn giao bước phối hợp liên phòng",
        message: 'Trần Tài đã hoàn thành bước "Phòng App đánh giá tính khả thi" và chuyển tiếp cho Đỗ Ngọc Diễm Trúc.',
        notification: { workflowId: 12, workflowCode: "WF26-0012", category: "application", link: { subTab: "workflows", itemId: "WF26-0012" } },
      },
      workflows,
      tasks
    );
    expect(r).toEqual({ kind: "workflow", item: workflows[0] });
  });

  it("a workflow that is not in the list never falls back to the task with the same number", () => {
    const r = resolveNotificationTarget(
      {
        id: "37",
        code: "WF26-0037",
        subTab: "workflows",
        notification: { workflowId: 37, workflowCode: "WF26-0037", link: { subTab: "workflows", itemId: "WF26-0037" } },
      },
      workflows,
      tasks
    );
    expect(r).toEqual({ kind: "workflow-missing", code: "WF26-0037" });
  });

  it("a workflow notice with only the numeric id matches the workflow id, not a task", () => {
    expect(resolveNotificationTarget({ id: "37", subTab: "workflows", notification: { workflowId: 37 } }, workflows, tasks)).toEqual({
      kind: "workflow-missing",
      code: "37",
    });
    expect(resolveNotificationTarget({ id: "40", subTab: "workflows" }, workflows, tasks)).toEqual({ kind: "workflow", item: workflows[1] });
  });

  it("a task notice opens the task by code or id", () => {
    expect(resolveNotificationTarget({ id: "37", subTab: "tasks", notification: { taskId: 37 } }, workflows, tasks)).toEqual({
      kind: "task",
      item: tasks[0],
    });
    expect(resolveNotificationTarget({ code: "TSK-0012", message: "Công việc TSK-0012 đã xong" }, workflows, tasks)).toEqual({
      kind: "task",
      item: tasks[1],
    });
  });

  it("a notice with no id or code is left to the caller", () => {
    expect(resolveNotificationTarget({ title: "Thông báo chung" }, workflows, tasks)).toEqual({ kind: "none" });
  });
});
