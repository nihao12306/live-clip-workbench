import { describe, expect, it, vi } from 'vitest';
import {
  computeNextPublishSlot,
  DEFAULT_FEISHU_BITABLE_CONFIG,
  stableClipUid,
  syncExportToFeishuBitables,
  type FeishuBitableClient,
} from '../src/main/text-feishu-bitable';
import type { TextClip } from '../src/shared/text-selection';

function sampleClip(overrides: Partial<TextClip> = {}): TextClip {
  return {
    id: 'clip-hu-01',
    name: '要不要为法学牺牲院校层次',
    topicValue: '明确取舍',
    completeness: '完整',
    title: '要不要为法学牺牲院校层次？',
    hook: { id: 'S1', ranges: [[0, 8]] },
    repeatHook: false,
    body: [{ id: 'S2', ranges: [[0, 12]] }],
    units: [
      { id: 'S1', startMs: 1000, endMs: 5000, text: '学法等于要亏分。' },
      { id: 'S2', startMs: 5000, endMs: 12000, text: '不干法千万别乱报法学。' },
    ],
    titles: [],
    hooks: [],
    notes: [],
    primaryRole: 'convert',
    ruleVersion: 'r4-c-v1',
    ...overrides,
  };
}

describe('导出到飞书后写入排期表（剪辑进度留空）并同步表现明细预建空行写文字稿', () => {
  it('未发布新切片：写入排期表（待安排 · 剪辑进度留空 · 含文字稿），并在表现明细表预建 1 行写最后一列文字稿', async () => {
    const scheduleRows: Array<{ record_id: string; fields: Record<string, unknown> }> = [];
    const perfRows: Array<{ record_id: string; fields: Record<string, unknown> }> = [];
    const scheduleFields: Array<{ field_id: string; field_name: string; type: number; property?: { options?: Array<{ name: string }> } }> = [
      { field_id: 'f_teacher', field_name: '出镜老师', type: 3, property: { options: [{ name: '胡老师' }, { name: '曾老师' }] } },
    ];
    const perfFields: Array<{ field_id: string; field_name: string; type: number; property?: { options?: Array<{ name: string }> } }> = [
      { field_id: 'f_p_teacher', field_name: '出镜老师', type: 3, property: { options: [{ name: '胡老师' }] } },
    ];

    const client: FeishuBitableClient = {
      listBitableFields: vi.fn(async (_app, tbl) =>
        tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleFields : perfFields,
      ),
      createBitableField: vi.fn(async (_app, tbl, name, type = 1) => {
        const created = { field_id: `f_txt_${tbl}`, field_name: name, type };
        if (tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId) scheduleFields.push(created);
        else perfFields.push(created);
        return created;
      }),
      updateBitableField: vi.fn(async () => {}),
      listBitableRecords: vi.fn(async (_app, tbl) =>
        tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleRows : perfRows,
      ),
      createBitableRecord: vi.fn(async (_app, tbl, fields) => {
        const record_id = `rec_${tbl}_${Math.random().toString(36).slice(2, 6)}`;
        const target = tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleRows : perfRows;
        target.push({ record_id, fields });
        return { record_id };
      }),
      updateBitableRecord: vi.fn(async (_app, tbl, recordId, fields) => {
        const target = tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleRows : perfRows;
        const row = target.find(r => r.record_id === recordId)!;
        row.fields = { ...row.fields, ...fields };
      }),
    };

    const res = await syncExportToFeishuBitables(client, {
      clip: sampleClip(),
      teacher: '胡老师',
      docUrl: 'https://my.feishu.cn/docx/docHu01',
    });

    expect(res.scheduleSynced).toBe(true);
    expect(res.transcriptBackfilled).toBe(1);
    expect(scheduleRows).toHaveLength(1);
    expect(scheduleRows[0].fields).toMatchObject({
      出镜老师: '胡老师',
      内容类型: '切片',
      视频标题: '要不要为法学牺牲院校层次？',
      文档链接: 'https://my.feishu.cn/docx/docHu01',
      clip_uid: stableClipUid('clip-hu-01'),
      文字稿: '学法等于要亏分。不干法千万别乱报法学。',
      排期占用状态: '待安排',
    });
    // 剪辑进度必须留空不填
    expect(scheduleRows[0].fields['剪辑进度']).toBeUndefined();

    // 表现明细表预建 1 条空行，仅填出镜老师、视频标题和最后一列文字稿
    expect(perfRows).toHaveLength(1);
    expect(perfRows[0].fields).toEqual({
      出镜老师: '胡老师',
      视频标题: '要不要为法学牺牲院校层次？',
      clip_uid: expect.stringMatching(/^clip_/),
      文字稿: '学法等于要亏分。不干法千万别乱报法学。',
    });
  });

  it('表现明细表已有对应记录时，严格按「出镜老师一致 + 标题匹配」刷新文字稿，不重复建行、不串老师、不动已有剪辑进度', async () => {
    const uid = stableClipUid('clip-hu-01');
    const scheduleRows = [
      {
        record_id: 'rec_sched_1',
        fields: { clip_uid: uid, 出镜老师: '胡老师', 排期占用状态: '已安排', 剪辑进度: '已剪辑' },
      },
    ];
    const perfRows = [
      {
        record_id: 'rec_perf_zeng',
        fields: { 出镜老师: '曾老师', 视频标题: '要不要为法学牺牲院校层次', 播放量: 9999 },
      },
      {
        record_id: 'rec_perf_hu_dy',
        fields: { 出镜老师: '胡老师', 平台: '抖音', 视频标题: '要不要为法学牺牲院校层次', 播放量: 18805 },
      },
      {
        record_id: 'rec_perf_hu_wx',
        fields: { 出镜老师: '胡老师', 平台: '视频号', 视频标题: '要不要为法学牺牲院校层次？', 播放量: 12000 },
      },
    ];

    const client: FeishuBitableClient = {
      listBitableFields: vi.fn(async () => [
        { field_id: 'f1', field_name: '出镜老师', type: 3, property: { options: [{ name: '胡老师' }, { name: '曾老师' }] } },
        { field_id: 'f2', field_name: '文字稿', type: 1 },
      ]),
      createBitableField: vi.fn(),
      updateBitableField: vi.fn(),
      listBitableRecords: vi.fn(async (_app, tbl) =>
        tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleRows : perfRows,
      ),
      createBitableRecord: vi.fn(),
      updateBitableRecord: vi.fn(async (_app, tbl, recordId, fields) => {
        const target = tbl === DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId ? scheduleRows : perfRows;
        const row = target.find(r => r.record_id === recordId)!;
        row.fields = { ...row.fields, ...fields };
      }),
    };

    const res = await syncExportToFeishuBitables(client, {
      clip: sampleClip(),
      teacher: '胡老师',
      docUrl: 'https://my.feishu.cn/docx/docHu02',
    });

    expect(res.scheduleSynced).toBe(true);
    expect(res.transcriptBackfilled).toBe(2);
    expect(client.createBitableRecord).not.toHaveBeenCalled();
    expect(scheduleRows[0].fields['排期占用状态']).toBe('已安排');
    expect(scheduleRows[0].fields['剪辑进度']).toBe('已剪辑');
    expect(perfRows[1].fields['文字稿']).toBe('学法等于要亏分。不干法千万别乱报法学。');
    expect(perfRows[2].fields['文字稿']).toBe('学法等于要亏分。不干法千万别乱报法学。');
    expect(perfRows[1].fields['播放量']).toBe(18805);
    expect((perfRows[0].fields as Record<string, unknown>)['文字稿']).toBeUndefined();
  });

  it('按更新节奏自动顺延下一个 18:00 发布日，未设节奏的老师留空', () => {
    const nowMs = Date.parse('2026-12-05T17:00:00+08:00');
    const rows = [
      { fields: { 出镜老师: '胡老师', 更新节奏: '日更', 排期占用状态: '已预约发布', 计划发布时间: Date.parse('2026-12-08T18:00:00+08:00') } },
      { fields: { 出镜老师: '张凡', 更新节奏: '周更3~4条(二/四/六/日)', 排期占用状态: '已安排', 计划发布时间: Date.parse('2026-12-13T18:00:00+08:00') } },
      { fields: { 出镜老师: '锐哥', 排期占用状态: '已安排', 计划发布时间: Date.parse('2026-12-10T18:00:00+08:00') } },
    ];

    expect(computeNextPublishSlot(rows, '胡老师', [], nowMs)?.formattedDate).toBe('2026/12/09');
    expect(computeNextPublishSlot(rows, '张凡', [], nowMs)?.formattedDate).toBe('2026/12/15');
    expect(computeNextPublishSlot(rows, '锐哥', [], nowMs)).toBeUndefined();
  });

  it('空白新表自动按统一标准补齐缺失列、绝不新建杂列，并安全跳过类型冲突列', async () => {
    const createdFieldsByTable: Record<string, Array<{ name: string; type: number }>> = {
      tblNewSched: [],
      tblNewPerf: [],
    };
    const createdRowsByTable: Record<string, Array<Record<string, unknown>>> = {
      tblNewSched: [],
      tblNewPerf: [],
    };
    const client: FeishuBitableClient = {
      listBitableFields: vi.fn(async (_app, tbl) => {
        if (tbl === 'tblNewSched') {
          // Simulate an existing column with a mismatched type (e.g. 计划发布时间 is Number=2 instead of Date=5)
          return [{ field_id: 'f_bad_date', field_name: '计划发布时间', type: 2 }];
        }
        return [];
      }),
      createBitableField: vi.fn(async (_app, tbl, name, type) => {
        createdFieldsByTable[tbl].push({ name, type });
        return { field_id: `f_${name}`, field_name: name };
      }),
      updateBitableField: vi.fn(),
      listBitableRecords: vi.fn(async () => []),
      createBitableRecord: vi.fn(async (_app, tbl, fields) => {
        createdRowsByTable[tbl].push(fields);
        return { record_id: `rec_${tbl}_1` };
      }),
      updateBitableRecord: vi.fn(),
    };

    const res = await syncExportToFeishuBitables(client, {
      clip: sampleClip(),
      teacher: '胡老师',
      docUrl: 'https://my.feishu.cn/docx/docNew',
      config: {
        scheduleAppToken: 'appNewA',
        scheduleTableId: 'tblNewSched',
        scheduleTableName: '新排期表',
        performanceAppToken: 'appNewB',
        performanceTableId: 'tblNewPerf',
        performanceTableName: '新表现表',
        performanceEnabled: true,
      },
    });

    expect(res.scheduleSynced).toBe(true);
    expect(res.message).toContain('新排期表');
    expect(res.message).toContain('自动补齐排期列');
    expect(res.message).toContain('排期表列类型不匹配已跳过：计划发布时间');
    // Standard columns created cleanly, non-core legacy columns (primary_role/rule_version) NEVER created
    const schedCreatedNames = createdFieldsByTable.tblNewSched.map(f => f.name);
    expect(schedCreatedNames).toContain('出镜老师');
    expect(schedCreatedNames).toContain('视频标题');
    expect(schedCreatedNames).toContain('文字稿');
    expect(schedCreatedNames).toContain('clip_uid');
    expect(schedCreatedNames).not.toContain('primary_role');
    expect(schedCreatedNames).not.toContain('rule_version');
    // Mismatched column was not written
    expect(createdRowsByTable.tblNewSched[0]['计划发布时间']).toBeUndefined();
    expect(createdRowsByTable.tblNewSched[0]['排期占用状态']).toBe('待安排');
    // Performance table only creates 4 clean columns (with clip_uid for anti-breakage)
    expect(createdFieldsByTable.tblNewPerf.map(f => f.name)).toEqual(['出镜老师', '视频标题', 'clip_uid', '文字稿']);
  });
});
