"""Read Ministry Open XML data tables. Does not evaluate formulas or open external links."""
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from datetime import datetime, timedelta
import re

S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
Value = str | int | float | bool | datetime | None


def tables(path: Path):
    with ZipFile(path) as book:
        if sum(info.file_size for info in book.infolist()) > 256 * 1024 * 1024:
            raise ValueError('Unexpectedly large workbook')
        def xml(name):
            raw = book.read(name)
            if b'<!DOCTYPE' in raw:
                raise ValueError('Unexpected DTD in workbook')
            return ET.fromstring(raw)
        strings = [''.join(t.text or '' for t in item.iter(S + 't'))
                   for item in xml('xl/sharedStrings.xml')]
        workbook = xml('xl/workbook.xml')
        base = datetime(1904, 1, 1) if workbook.find(S+'workbookPr') is not None and workbook.find(S+'workbookPr').get('date1904') == '1' else datetime(1899, 12, 30)
        styles = xml('xl/styles.xml')
        date_formats = set(range(14, 23)) | {45, 46, 47}
        for fmt in styles.iter(S+'numFmt'):
            if re.search(r'[dy]', fmt.get('formatCode', ''), re.I):
                date_formats.add(int(fmt.get('numFmtId')))
        date_styles = {i for i, v in enumerate(styles.find(S+'cellXfs')) if int(v.get('numFmtId', 0)) in date_formats}
        targets = {x.get('Id'): x.get('Target') for x in xml('xl/_rels/workbook.xml.rels')}

        def value(cell) -> Value:
            kind = cell.get('t', 'n')
            raw = cell.findtext(S+'v')
            if kind == 'inlineStr':
                return ''.join(t.text or '' for t in cell.iter(S+'t'))
            if raw is None:
                return None
            if kind == 's':
                return strings[int(raw)]
            if kind == 'b':
                return raw == '1'
            if kind == 'd':
                return datetime.fromisoformat(raw)
            if kind == 'n':
                number = float(raw)
                if int(cell.get('s', '0')) in date_styles:
                    return base + timedelta(days=number)
                return int(number) if number.is_integer() else number
            if kind == 'e':
                raise ValueError(f'Error cell {cell.get("r")}')
            return raw

        for sheet in workbook.find(S+'sheets'):
            target = targets[sheet.get(R+'id')]
            root = xml(target.lstrip('/') if target.startswith('/') else 'xl/'+target)
            rows = []
            for row in root.find(S+'sheetData'):
                values = {cell.get('r').rstrip('0123456789'): value(cell) for cell in row.iter(S+'c')}
                if any(v is not None for v in values.values()):
                    rows.append((int(row.get('r')), values))
            yield sheet.get('name'), rows
