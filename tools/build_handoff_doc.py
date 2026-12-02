from __future__ import annotations

import re
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "handoff" / "直播回放智能切片工作台_交接文档.md"
OUTPUT = ROOT / "handoff" / "直播回放智能切片工作台_交接文档.docx"

BLACK = "000000"
GRAY = "F2F4F7"
HEADER_GRAY = "E8EEF5"
BORDER_GRAY = "C8D0D9"
FONT = "SimHei"


def set_cell_shading(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_margins(cell, top=70, start=100, bottom=70, end=100) -> None:
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for margin, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{margin}"))
        if node is None:
            node = OxmlElement(f"w:{margin}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_cell_borders(table, color=BORDER_GRAY, size="4") -> None:
    tbl = table._tbl
    tbl_pr = tbl.tblPr
    borders = tbl_pr.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = qn(f"w:{edge}")
        element = borders.find(tag)
        if element is None:
            element = OxmlElement(f"w:{edge}")
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def set_run_font(run, size: float | None = None, bold: bool | None = None, italic: bool | None = None) -> None:
    run.font.name = FONT
    run._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
    run._element.rPr.rFonts.set(qn("w:ascii"), FONT)
    run._element.rPr.rFonts.set(qn("w:hAnsi"), FONT)
    run.font.color.rgb = RGBColor.from_string(BLACK)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if italic is not None:
        run.italic = italic


def set_paragraph_font(paragraph, size: float | None = None, bold: bool | None = None) -> None:
    for run in paragraph.runs:
        set_run_font(run, size=size, bold=bold)


def add_page_number(paragraph) -> None:
    run = paragraph.add_run()
    set_run_font(run, size=9)
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = "PAGE"
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    text = OxmlElement("w:t")
    text.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.extend([begin, instr, separate, text, end])


def add_text_runs(paragraph, text: str, base_size: float = 10.5, base_bold: bool = False) -> None:
    """Add a small Markdown inline subset while forcing SimHei everywhere."""
    token_re = re.compile(r"(\*\*.*?\*\*|`.*?`|\*[^*]+\*)")
    cursor = 0
    for match in token_re.finditer(text):
        if match.start() > cursor:
            run = paragraph.add_run(text[cursor:match.start()])
            set_run_font(run, size=base_size, bold=base_bold)
        token = match.group(0)
        if token.startswith("**") and token.endswith("**"):
            run = paragraph.add_run(token[2:-2])
            set_run_font(run, size=base_size, bold=True)
        elif token.startswith("`") and token.endswith("`"):
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, size=base_size, bold=base_bold)
        else:
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, size=base_size, bold=True)
        cursor = match.end()
    if cursor < len(text):
        run = paragraph.add_run(text[cursor:])
        set_run_font(run, size=base_size, bold=base_bold)


def add_bullet(doc: Document, text: str, level: int = 0, checklist: str | None = None) -> None:
    style = "List Bullet" if level == 0 else "List Bullet 2"
    paragraph = doc.add_paragraph(style=style)
    paragraph.paragraph_format.left_indent = Cm(0.65 + level * 0.45)
    paragraph.paragraph_format.first_line_indent = Cm(-0.28)
    if checklist:
        add_text_runs(paragraph, f"{checklist} {text}")
    else:
        add_text_runs(paragraph, text)


def add_numbered(doc: Document, text: str, level: int = 0) -> None:
    style = "List Number" if level == 0 else "List Number 2"
    paragraph = doc.add_paragraph(style=style)
    paragraph.paragraph_format.left_indent = Cm(0.65 + level * 0.45)
    paragraph.paragraph_format.first_line_indent = Cm(-0.28)
    add_text_runs(paragraph, text)


def add_table(doc: Document, rows: list[list[str]]) -> None:
    if not rows:
        return
    table = doc.add_table(rows=1, cols=len(rows[0]))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    set_cell_borders(table)
    header = table.rows[0].cells
    for index, value in enumerate(rows[0]):
        header[index].text = ""
        set_cell_shading(header[index], HEADER_GRAY)
        header[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        set_cell_margins(header[index])
        p = header[index].paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        add_text_runs(p, value.strip(), base_size=9.4, base_bold=True)
    for row_values in rows[1:]:
        cells = table.add_row().cells
        for index, value in enumerate(row_values):
            cells[index].text = ""
            cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
            set_cell_margins(cells[index])
            p = cells[index].paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            add_text_runs(p, value.strip(), base_size=9.2)
    doc.add_paragraph().paragraph_format.space_after = Pt(1)


def parse_table(lines: list[str], start: int) -> tuple[list[list[str]], int]:
    rows: list[list[str]] = []
    index = start
    while index < len(lines) and lines[index].strip().startswith("|"):
        raw = lines[index].strip().strip("|")
        cells = [cell.strip() for cell in raw.split("|")]
        if not all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells):
            rows.append(cells)
        index += 1
    return rows, index


def setup_styles(doc: Document) -> None:
    normal = doc.styles["Normal"]
    normal.font.name = FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
    normal._element.rPr.rFonts.set(qn("w:ascii"), FONT)
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), FONT)
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor.from_string(BLACK)
    normal.paragraph_format.space_after = Pt(5)
    normal.paragraph_format.line_spacing = 1.18
    for name, size, before, after in (
        ("Title", 25, 0, 12),
        ("Heading 1", 16, 16, 7),
        ("Heading 2", 13, 12, 5),
        ("Heading 3", 11.5, 9, 4),
        ("Heading 4", 10.8, 7, 3),
    ):
        style = doc.styles[name]
        style.font.name = FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
        style._element.rPr.rFonts.set(qn("w:ascii"), FONT)
        style._element.rPr.rFonts.set(qn("w:hAnsi"), FONT)
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = RGBColor.from_string(BLACK)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True
    for name in ("List Bullet", "List Bullet 2", "List Number", "List Number 2"):
        style = doc.styles[name]
        style.font.name = FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), FONT)
        style._element.rPr.rFonts.set(qn("w:ascii"), FONT)
        style._element.rPr.rFonts.set(qn("w:hAnsi"), FONT)
        style.font.size = Pt(10.2)
        style.font.color.rgb = RGBColor.from_string(BLACK)
        style.paragraph_format.space_after = Pt(2)
        style.paragraph_format.line_spacing = 1.15


def setup_page(doc: Document) -> None:
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.65)
    section.bottom_margin = Cm(1.55)
    section.left_margin = Cm(1.7)
    section.right_margin = Cm(1.7)
    section.header_distance = Cm(0.75)
    section.footer_distance = Cm(0.75)

    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.LEFT
    header.paragraph_format.space_after = Pt(0)
    add_text_runs(header, "直播回放智能切片工作台  ·  工作交接文档", base_size=8.5, base_bold=True)
    header.add_run("  ·  ")
    add_text_runs(header, "0.1.35", base_size=8.5)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_text_runs(footer, "内部交接资料  ·  第 ", base_size=8.5)
    add_page_number(footer)
    add_text_runs(footer, " 页", base_size=8.5)


def add_title_block(doc: Document) -> None:
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(12)
    p.paragraph_format.space_after = Pt(3)
    run = p.add_run("直播回放智能切片工作台")
    set_run_font(run, size=25, bold=True)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(14)
    run = p.add_run("完整工作交接文档")
    set_run_font(run, size=15, bold=True)

    table = doc.add_table(rows=4, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    set_cell_borders(table)
    values = [
        ("文档版本", "1.0"),
        ("交接日期", "2026 年 8 月 14 日"),
        ("对应软件版本", "0.1.35"),
        ("项目目录", "D:\\codex\\live-clip-workbench"),
    ]
    for r, (label, value) in enumerate(values):
        for c, text in enumerate((label, value)):
            cell = table.rows[r].cells[c]
            cell.text = ""
            set_cell_margins(cell, top=85, start=130, bottom=85, end=130)
            if c == 0:
                set_cell_shading(cell, HEADER_GRAY)
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            add_text_runs(p, text, base_size=9.8, base_bold=(c == 0))
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def render_markdown(doc: Document, markdown: str) -> None:
    lines = markdown.replace("\r\n", "\n").split("\n")
    index = 0
    paragraph_buffer: list[str] = []

    def flush_paragraph() -> None:
        nonlocal paragraph_buffer
        if not paragraph_buffer:
            return
        text = " ".join(part.strip() for part in paragraph_buffer).strip()
        if text:
            p = doc.add_paragraph()
            p.paragraph_format.widow_control = True
            add_text_runs(p, text)
        paragraph_buffer = []

    while index < len(lines):
        raw = lines[index]
        line = raw.strip()
        if not line or line in ("<div style=\"font-family: SimHei, 'Microsoft YaHei', sans-serif; color: #000000; line-height: 1.8;\">", "</div>"):
            flush_paragraph()
            index += 1
            continue
        if line == "---":
            flush_paragraph()
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            run = p.add_run("────────────────────────────────────────────────")
            set_run_font(run, size=7.5)
            index += 1
            continue
        if line.startswith("|") and index + 1 < len(lines) and lines[index + 1].strip().startswith("|"):
            flush_paragraph()
            rows, index = parse_table(lines, index)
            add_table(doc, rows)
            continue
        heading = re.match(r"^(#{1,4})\s+(.*)$", line)
        if heading:
            flush_paragraph()
            level = len(heading.group(1))
            text = heading.group(2).strip()
            if level == 1 and text == "直播回放智能切片工作台":
                index += 1
                continue
            p = doc.add_paragraph(style=f"Heading {level}")
            add_text_runs(p, text, base_size={1: 16, 2: 13, 3: 11.5, 4: 10.8}[level], base_bold=True)
            index += 1
            continue
        if line.startswith(">"):
            flush_paragraph()
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.55)
            p.paragraph_format.right_indent = Cm(0.35)
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(6)
            add_text_runs(p, line[1:].strip(), base_size=10.4, base_bold=True)
            index += 1
            continue
        if line.startswith("```"):
            flush_paragraph()
            index += 1
            code_lines: list[str] = []
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code_lines.append(lines[index])
                index += 1
            if index < len(lines):
                index += 1
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.45)
            p.paragraph_format.right_indent = Cm(0.45)
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(5)
            p.paragraph_format.line_spacing = 1.05
            pPr = p._p.get_or_add_pPr()
            shd = OxmlElement("w:shd")
            shd.set(qn("w:fill"), GRAY)
            pPr.append(shd)
            add_text_runs(p, "\n".join(code_lines), base_size=9.2)
            continue
        ordered = re.match(r"^(\d+)\.\s+(.*)$", line)
        if ordered:
            flush_paragraph()
            add_numbered(doc, ordered.group(2))
            index += 1
            continue
        bullet = re.match(r"^[-*]\s+(.*)$", line)
        if bullet:
            flush_paragraph()
            item = bullet.group(1)
            if item.startswith("[ ] "):
                add_bullet(doc, item[4:], checklist="☐")
            elif item.startswith("[x] ") or item.startswith("[X] "):
                add_bullet(doc, item[4:], checklist="☑")
            else:
                add_bullet(doc, item)
            index += 1
            continue
        paragraph_buffer.append(line)
        index += 1
    flush_paragraph()


def main() -> None:
    doc = Document()
    setup_styles(doc)
    setup_page(doc)
    add_title_block(doc)
    doc.add_page_break()
    render_markdown(doc, SOURCE.read_text(encoding="utf-8"))
    # Force all existing runs, including table runs, to SimHei and black.
    for paragraph in doc.paragraphs:
        for run in paragraph.runs:
            set_run_font(run)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        set_run_font(run)
    doc.core_properties.title = "直播回放智能切片工作台·完整工作交接文档"
    doc.core_properties.subject = "本地直播回放智能切片工作台的产品、规则、代码、操作和验收交接"
    doc.core_properties.author = "闪剪工作台项目"
    doc.core_properties.comments = "所有正文使用黑体；对应软件版本 0.1.35。"
    doc.save(OUTPUT)
    print(OUTPUT)


if __name__ == "__main__":
    main()
