import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminDataTable } from "@/components/admin/admin-data-table";
import { buildCompetitionRequest, competitionToForm } from "@/components/admin/competition-editor";
import type { Competition } from "@/lib/types";

test("remote table renders the supplied page once and reports the server total", () => {
  const html = renderToStaticMarkup(createElement(AdminDataTable<{ id: string }>, {
    data: [{ id: "second-page-record" }], columns: [{ accessorKey: "id", header: "记录" }],
    pagination: { pageIndex: 1, pageSize: 10 }, rowCount: 31, onPaginationChange: () => undefined,
    getRowId: row => row.id, searchPlaceholder: "搜索",
  }));
  assert.match(html, /31 条结果/);
  assert.match(html, /second-page-record/);
  assert.match(html, /第 2 页 \/ 共 4 页/);
  assert.doesNotMatch(html, /暂无记录/);
});

test("table loading and failure remain distinct from a successful empty result", () => {
  const props = { data: [], columns: [{ accessorKey: "id" }], searchPlaceholder: "搜索" };
  assert.match(renderToStaticMarkup(createElement(AdminDataTable, { ...props, loading: true })), /正在加载/);
  const error = renderToStaticMarkup(createElement(AdminDataTable, { ...props, error: "服务不可用", onRetry: () => undefined }));
  assert.match(error, /role="alert"/); assert.match(error, /重试/); assert.doesNotMatch(error, /暂无记录/);
});

test("competition form roundtrips dates, clears optional values and isolates nested editor state", () => {
  const competition = { id: "a", title: "比赛 A", category: "数学", competitionYear: 2026, recognition: "unlisted",
    summary: "摘要", department: "学院", registrationMode: "individual", status: "draft", ctaType: "internal_only",
    registrationStartAt: "2026-10-01T02:30:00.000Z", location: "原地点", description: "<p>原文</p>",
    timeline: [{ label: "报名", date: "2026-10-01", description: "原时间线" }], faqs: [{ question: "Q", answer: "A" }],
  } as Competition;
  const first = competitionToForm(competition), second = competitionToForm({ ...competition, id: "b", title: "比赛 B" });
  first.timeline[0].description = "修改"; first.faqs[0].answer = "修改";
  assert.equal(second.timeline[0].description, "原时间线"); assert.equal(competition.faqs[0].answer, "A");
  assert.equal(buildCompetitionRequest(second, "b").registrationStartAt, competition.registrationStartAt);
  first.location = ""; first.description = ""; first.registrationStartAt = "";
  const payload = JSON.parse(JSON.stringify(buildCompetitionRequest(first, "a")));
  assert.equal(payload.location, ""); assert.equal(payload.description, ""); assert.equal(payload.registrationStartAt, "");
  assert.equal(payload.maxTeamSize, 1);
});
