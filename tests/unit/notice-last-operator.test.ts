import assert from "node:assert/strict";
import test from "node:test";

import { resolveNoticeLastOperator } from "@/lib/contracts/portal";

test("resolveNoticeLastOperator returns minimal user identity without extra fields", () => {
  const result = resolveNoticeLastOperator({
    operatorId: "  user-123  ",
    operatorName: "  张老师  ",
  });
  assert.deepEqual(result, {
    id: "user-123",
    name: "张老师",
    kind: "user",
  });
  assert.deepEqual(Object.keys(result).sort(), ["id", "kind", "name"]);
});

test("resolveNoticeLastOperator distinguishes explicit system operations from unknown/null history", () => {
  assert.deepEqual(resolveNoticeLastOperator({ isSystem: true }), {
    id: null,
    name: "系统",
    kind: "system",
  });

  for (const input of [
    {},
    { operatorId: null, operatorName: null },
    { operatorId: "user-123", operatorName: "   " },
    { operatorId: "   ", operatorName: "已删账号残影" },
    { operatorId: null, operatorName: "无主名字" },
  ]) {
    assert.deepEqual(resolveNoticeLastOperator(input), {
      id: null,
      name: "未知",
      kind: "unknown",
    });
  }
});
