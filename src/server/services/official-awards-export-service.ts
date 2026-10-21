import * as XLSX from "xlsx";
import type { SessionUser } from "@/lib/auth/session";
import { awardExportQuery } from "@/lib/contracts/official-awards";
import { decryptAwardSource } from "@/lib/security/official-awards";
import { neutralizeSpreadsheetCell } from "@/lib/security/spreadsheet";
import { readOfficialAwards } from "@/server/repositories/official-awards-repository";

/** Buffer generation is inside the authorized snapshot; repository audit must commit before return. */
export async function exportOfficialAwards(actor: SessionUser, competitionId: string, rawQuery: unknown) {
  const query = awardExportQuery.parse(rawQuery);
  return readOfficialAwards(actor, competitionId, query, "export", (data, requestId) => {
    const byAward = new Map<string, typeof data.members>();
    const teachersByAward = new Map<string, typeof data.advisors>();
    for (const member of data.members) { const list = byAward.get(member.awardId) ?? []; list.push(member); byAward.set(member.awardId, list); }
    for (const advisor of data.advisors) { const list = teachersByAward.get(advisor.awardId) ?? []; list.push(advisor); teachersByAward.set(advisor.awardId, list); }
    const commonHeaders = ["奖项ID", "比赛ID", "获奖年度", "获奖日期", "赛道", "奖种", "团队名称", "官方奖项名称", "官方等级原文", "规范等级", "官方编号", "学生人次", "身份已核实人数", "身份未核实人次", "指导老师"];
    const headers = [...commonHeaders, ...(query.view === "award" ? ["获奖学生", "学生姓名原文", "学号", "学校", "学院", "专业", "年级", "身份状态"] : ["成员ID", "人物ID", "学生姓名", "学生姓名原文", "学号", "学校", "学院", "专业", "年级", "身份状态", "来源报名UUID", "来源修订", "成员类型", "成员位置", "学校来源", "学院来源", "专业来源", "年级来源"])];
    const text = (value: string | number | null | undefined) => value === null || value === undefined || value === "" ? "未知" : String(value);
    const exportRows: string[][] = [];
    for (const award of data.awards) {
      const students = byAward.get(award.id) ?? [], teachers = teachersByAward.get(award.id) ?? [];
      const common = [award.id, competitionId, text(award.awardYear), text(award.awardDate), text(award.subTrack), award.awardKind === "team" ? "团队" : "个人", text(award.teamName), text(award.awardTitleRaw), text(award.levelRaw), award.levelCode, text(award.externalAwardNo), String(students.length), String(new Set(students.map(m => m.personId).filter(Boolean)).size), String(students.filter(m => !m.personId).length), teachers.length ? teachers.map(t => t.displayName).join("；") : "无"];
      const studentValues = (member: typeof students[number]) => [member.displayName, member.officialName, member.studentNoCiphertext ? decryptAwardSource(member.studentNoCiphertext) : "未知", text(member.schoolSnapshot), text(member.collegeSnapshot), text(member.majorSnapshot), text(member.gradeSnapshot), member.personId ? "已核实" : "未核实"];
      if (query.view === "award") {
        const studentRows = students.map(studentValues);
        exportRows.push([...common, ...Array.from({ length: 8 }, (_, index) => studentRows.map(row => row[index]).join("；") || "未知")]);
      } else {
        for (const member of students) {
          const sources = member.snapshotSourcesJson as Record<string, string>;
          exportRows.push([...common, member.id, text(member.personId), ...studentValues(member), text(member.sourceRegistrationId), text(member.sourceRevisionNo), text(member.sourceMemberKind), text(member.sourceMemberPosition), ...["school", "college", "major", "grade"].map(key => sources[key] ?? "unknown")]);
        }
      }
    }
    const cells = [headers, ...exportRows].map(row => row.map(neutralizeSpreadsheetCell));
    let body: Buffer;
    if (query.format === "xlsx") {
      const workbook = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet(cells);
      XLSX.utils.book_append_sheet(workbook, sheet, query.view === "award" ? "奖项名单" : "获奖学生");
      body = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    } else {
      body = Buffer.from("\uFEFF" + cells.map(row => row.map(value => `"${value.replace(/"/g, '""')}"`).join(",")).join("\r\n"), "utf8");
    }
    // Fixed ASCII components only; official names, source labels and filenames never enter this header.
    const filename = `official-awards-${competitionId}-${query.view}.${query.format}`;
    return { body, headers: {
      "Content-Type": query.format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Content-Length": String(body.byteLength), "X-Request-Id": requestId,
    } };
  });
}
