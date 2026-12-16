#!/usr/bin/env python3
"""홍보용 무료 '선결제 장부 양식' 엑셀 파일을 만든다.

  python3 harness/build-ledger-form.py          → homepage/files/prepaid-ledger-form.xlsx
  python3 harness/build-ledger-form.py OUT.xlsx → 다른 곳에 만든다(확인용)

필요한 것: openpyxl (pip install openpyxl — 리포에 의존성으로 두지 않는다. 만들 때만 쓴다)

이 양식은 앱 없이도 쓸모가 있어야 한다(미끼가 아니다). 그래서 계산은 엑셀 안에서 끝나고, 앱으로 옮기는 시트는 덤이다.
시트 4개(이름은 홈페이지·사용법 문구와 맞춘다 — 바꾸면 homepage/ledger-form.html도 함께 고칠 것):
  1. 사용법          — 쓰는 순서·주의·앱으로 옮기는 법
  2. 명단·잔액       — 번호|소속|부서|이름|맡긴 돈|더 맡긴 돈|쓴 돈(자동)|남은 돈(자동)|메모, 100명
  3. 사용 기록       — 날짜|이름|쓴 돈|확인(서명)|메모, 500줄, 이름은 [명단·잔액]의 이름 목록에서 고른다
  4. 앱으로 옮기기   — 소속|부서|이름|금액. 밥장부 앱 [엑셀 명단(CSV) 불러오기]가 읽는 네 칸만 둔다.

앱의 CSV 읽기 규칙(index.html onCsvFile — 이 양식을 고치기 전에 그쪽을 먼저 볼 것):
  · 제목 줄 = 처음 10줄 안에서 '이름|성명|직원명' 칸과 '금액|선입금|입금' 칸이 함께 있는 첫 줄. 칸은 각각 처음 맞는 것.
  · 이름이 빈 줄은 건너뛴다(그래서 빈 수식 줄의 ',,,'은 문제없다).
  · 금액이 0 이하·숫자 아님이면 그 줄이 '금액 오류'가 되고 **파일 전체를 등록할 수 없다**
    → 4번 시트는 남은 돈이 0원 이하인 분을 빈 줄로 둔다.
  · 부서가 비면 '부서명 없음' 오류 → 4번 시트는 부서가 빈 분을 '기타'로 보낸다.
"""
import sys
from datetime import date
from pathlib import Path

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.workbook.properties import CalcProperties
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.properties import PageSetupProperties

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'homepage' / 'files' / 'prepaid-ledger-form.xlsx'

FONT = '맑은 고딕'
INK, NAVY, MUTED = '1F2421', '1E4E86', '575D59'
TINT, AUTO, RULE = 'F4F3EF', 'EAF0F7', 'C9C7BF'

N_PEOPLE = 100       # [명단·잔액] 사람 수
N_USES = 500         # [사용 기록] 줄 수
P_FIRST = 4          # [명단·잔액] 첫 사람 줄(1 제목, 2 합계, 3 머리줄)
U_FIRST = 4          # [사용 기록] 첫 기록 줄(1 제목, 2 합계, 3 머리줄)
P_LAST = P_FIRST + N_PEOPLE - 1
U_LAST = U_FIRST + N_USES - 1
SP = "'명단·잔액'"   # 가운뎃점이 든 시트 이름은 따옴표로 감싼다
SU = "'사용 기록'"
EXAMPLE = '(예시 — 지우고 쓰세요)'
MONEY = '#,##0;[Red]-#,##0;0'

thin = Side(style='thin', color=RULE)
navy_line = Side(style='medium', color=NAVY)
GRID = Border(left=thin, right=thin, top=thin, bottom=thin)
HEAD = Border(left=thin, right=thin, top=thin, bottom=navy_line)


def f(size=11, bold=False, color=INK, italic=False):
    return Font(name=FONT, size=size, bold=bold, color=color, italic=italic)


def fill(rgb):
    return PatternFill('solid', start_color=rgb, end_color=rgb)


def a4(ws, title_rows=None, landscape=False):
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = 'landscape' if landscape else 'portrait'
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    ws.page_margins.left = ws.page_margins.right = 0.5
    ws.page_margins.top = 0.6
    ws.page_margins.bottom = 0.6
    ws.print_options.horizontalCentered = True
    if title_rows:
        ws.print_title_rows = title_rows
    ws.oddFooter.center.text = '&P / &N 쪽 · 무료 양식 · 밥장부 bapjangbu.com'
    ws.oddFooter.center.size = 8
    ws.oddFooter.center.font = FONT


def header_row(ws, row, labels, auto_cols=()):
    for i, label in enumerate(labels, start=1):
        c = ws.cell(row=row, column=i, value=label)
        c.font = f(12, True, NAVY if i in auto_cols else INK)
        c.fill = fill(AUTO if i in auto_cols else TINT)
        c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        c.border = HEAD
    ws.row_dimensions[row].height = 30


def example_grey(ws, rng, memo_col):
    """메모 칸에 '(예시'가 있는 줄은 회색으로 — 지우면 저절로 보통 글씨가 된다(서식이 남지 않는다)."""
    ws.conditional_formatting.add(
        rng, FormulaRule(formula=[f'ISNUMBER(SEARCH("(예시",${memo_col}{rng.split(":")[0][1:]}))'],
                         font=Font(color='8A8F8B', italic=True)))


wb = Workbook()
# 기본 글꼴(빈 칸까지)을 맑은 고딕으로
for st in wb._named_styles:
    if st.name == 'Normal':
        st.font = Font(name=FONT, size=11)
wb._fonts[0] = Font(name=FONT, size=11)
wb.calculation = CalcProperties(fullCalcOnLoad=True)   # 엑셀·넘버스가 열 때 다시 계산한다(저장된 계산값이 없으므로)
wb.properties.title = '선결제(미리 맡긴 돈) 장부 양식'
wb.properties.creator = '밥장부 운영자'
wb.properties.subject = '누구나 무료로 쓰는 양식 · bapjangbu.com'

# ─────────────────────────────── 1. 사용법 ───────────────────────────────
ws = wb.active
ws.title = '사용법'
ws.sheet_view.showGridLines = False
ws.column_dimensions['A'].width = 4
ws.column_dimensions['B'].width = 92
LINES = [
    ('title', '선결제(미리 맡긴 돈) 장부 양식'),
    ('lead', '단골손님이나 근처 회사가 돈을 미리 맡기면, 이름별로 맡긴 돈·쓴 돈·남은 돈을 적는 표예요. 가입 없이 누구나 무료로 써요.'),
    ('gap', ''),
    ('h', '쓰는 순서'),
    ('num', '1.  [명단·잔액] 시트에 맡긴 분의 소속·부서·이름과 [맡긴 돈]을 한 줄씩 적어요. 회색 글씨 세 줄은 예시예요 — 지우고 쓰세요.'),
    ('num', '2.  돈을 더 맡기면 그분 줄의 [더 맡긴 돈]에 지금까지 더 맡긴 돈을 모두 합해 적어요. (=30000+20000 처럼 적어도 돼요)'),
    ('num', '3.  손님이 쓸 때마다 [사용 기록] 시트에 날짜·이름·쓴 돈을 한 줄씩 적어요. 이름 칸을 누르면 [명단·잔액]의 이름 목록이 나와요 — 거기서 고르세요.'),
    ('num', '4.  [명단·잔액]의 [쓴 돈]과 [남은 돈]은 저절로 계산돼요. 남은 돈이 모자라 마이너스가 되면 빨간 글씨로 보여요.'),
    ('num', '5.  [사용 기록]의 [확인(서명)] 칸에 손님 서명이나 확인 표시를 받아 두면, 나중에 서로 기억이 달라도 맞춰 보기 쉬워요.'),
    ('gap', ''),
    ('h', '주의'),
    ('body', '·  같은 이름이 두 분이면 이름 뒤에 번호를 붙여 구별해요. (예: 김영희, 김영희2)'),
    ('body', '·  [사용 기록]의 이름은 [명단·잔액]의 이름과 글자가 똑같아야 저절로 계산돼요(띄어쓰기도). 그래서 목록에서 고르게 해 두었어요.'),
    ('body', '·  회사가 맡긴 돈이면 소속 칸에 회사 이름을 적어 두세요. 머리줄의 ▼(필터)에서 소속을 그 회사로 고르면 그 회사 직원 줄만 보여요.'),
    ('body', '·  [사용 기록] 맨 위의 "명단에 없는 이름의 쓴 돈"이 0이 아니면, 이름이 명단과 다르게 적혔거나 명단에 같은 이름이 두 번 있다는 뜻이에요.'),
    ('gap', ''),
    ('h', '인쇄해서 손으로 써도 돼요'),
    ('body', '[명단·잔액]과 [사용 기록]은 A4 세로로 인쇄되게 맞춰 두었어요. 손글씨용으로 칸을 넉넉하게 만든 인쇄용 PDF도 bapjangbu.com/ledger-form.html 에서 받을 수 있어요.'),
    ('gap', ''),
    ('h', '앱으로 옮기고 싶을 때 (밥장부 앱 — 가게 태블릿·폰에서 쓰는 무료 장부)'),
    ('num', '1.  [앱으로 옮기기] 시트를 열어요. 남은 돈이 있는 분이 소속·부서·이름·금액(= 남은 돈)으로 저절로 채워져 있어요.'),
    ('num', '2.  그 시트를 연 채로 [파일] → [다른 이름으로 저장]에서 파일 형식을 CSV로 골라 저장해요. (CSV UTF-8, CSV(쉼표로 분리) 둘 다 돼요. 지금 연 시트만 저장돼요)'),
    ('num', '3.  밥장부 앱의 [설정] → [수동 등록] 카드 → [엑셀 명단(CSV) 불러오기]에서 그 파일을 고르면, 남은 돈이 그대로 이어져요.'),
    ('note', '※ 남은 돈이 0원이거나 마이너스인 분은 옮기지 않아요(앱이 0원 이하 금액은 받지 않아요). 그런 분은 앱에서 [한 명씩 등록]으로 넣으면 돼요. 부서를 비워 둔 분은 \'기타\' 부서로 들어가요.'),
    ('note', '※ 같은 파일은 한 번만 불러오세요. 두 번 불러오면 이미 있는 분으로 보고 남은 돈을 한 번 더 더해요. 앱은 저장하기 전에 명단과 금액을 표로 보여 주니, 그때 한 번 더 확인하세요.'),
    ('gap', ''),
    ('foot', '누구나 무료로 쓰는 양식이에요 · 밥장부 bapjangbu.com — 돈을 받거나 보내지 않는 무료 장부 앱(시범 운영 중)'),
]
STYLE = {
    'title': (f(18, True, NAVY), 34), 'lead': (f(12), 36), 'gap': (f(), 10), 'h': (f(13, True, INK), 26),
    'num': (f(11.5), 34), 'body': (f(11.5), 34), 'note': (f(11, color=MUTED), 34), 'foot': (f(10.5, color=MUTED), 24),
}
for i, (kind, text) in enumerate(LINES, start=2):
    c = ws.cell(row=i, column=2, value=text or None)
    font, height = STYLE[kind]
    c.font = font
    c.alignment = Alignment(vertical='center', wrap_text=True, indent=1 if kind in ('num', 'body', 'note') else 0)
    ws.row_dimensions[i].height = height
    if kind == 'h':
        c.border = Border(bottom=Side(style='thin', color=NAVY))
    if kind == 'foot':
        c.border = Border(top=Side(style='thin', color=RULE))
a4(ws)

# ─────────────────────────────── 2. 명단·잔액 ───────────────────────────────
wp = wb.create_sheet('명단·잔액')
widths = [6, 13, 12, 13, 12, 12, 13, 13, 22]
for col, w in zip('ABCDEFGHI', widths):
    wp.column_dimensions[col].width = w
wp['A1'] = '명단·잔액 — 맡긴 분마다 한 줄씩'
wp['A1'].font = f(15, True, NAVY)
wp['A1'].alignment = Alignment(vertical='center')
wp.merge_cells('A1:F1')
wp['G1'] = '흰 칸에 적고, 파란 칸은 저절로 계산돼요'
wp['G1'].font = f(10, color=MUTED)
wp['G1'].alignment = Alignment(horizontal='right', vertical='center')
wp.merge_cells('G1:I1')
wp.row_dimensions[1].height = 30

wp['A2'] = '합계'
wp['A2'].font = f(12, True)
wp['A2'].alignment = Alignment(horizontal='right', vertical='center')
wp.merge_cells('A2:D2')
for col in 'EFGH':
    c = wp[f'{col}2']
    c.value = f'=SUM({col}{P_FIRST}:{col}{P_LAST})'
    c.number_format = MONEY
    c.font = f(12, True, NAVY if col in 'GH' else INK)
    c.alignment = Alignment(horizontal='right', vertical='center')
wp['I2'] = '← 모든 분의 합계'
wp['I2'].font = f(10, color=MUTED)
for col in 'ABCDEFGHI':
    wp[f'{col}2'].border = Border(top=thin, bottom=thin)
    wp[f'{col}2'].fill = fill(TINT)
wp.row_dimensions[2].height = 26

header_row(wp, 3, ['번호', '소속', '부서', '이름', '맡긴 돈', '더 맡긴 돈', '쓴 돈(자동)', '남은 돈(자동)', '메모'], auto_cols=(7, 8))

for k in range(N_PEOPLE):
    r = P_FIRST + k
    wp.row_dimensions[r].height = 22
    for col in 'ABCDEFGHI':
        c = wp[f'{col}{r}']
        c.border = GRID
        c.font = f(11)
        c.alignment = Alignment(vertical='center', horizontal='center' if col == 'A' else ('right' if col in 'EFGH' else 'left'))
    wp[f'A{r}'] = k + 1
    wp[f'A{r}'].font = f(10, color=MUTED)
    for col in 'EF':
        wp[f'{col}{r}'].number_format = MONEY
    wp[f'G{r}'] = f'=IF(D{r}="","",SUMIF({SU}!$B${U_FIRST}:$B${U_LAST},D{r},{SU}!$C${U_FIRST}:$C${U_LAST}))'
    wp[f'H{r}'] = f'=IF(D{r}="","",N(E{r})+N(F{r})-G{r})'
    for col in 'GH':
        wp[f'{col}{r}'].number_format = MONEY
        wp[f'{col}{r}'].fill = fill(AUTO)
    wp[f'H{r}'].font = f(11, True)

# 예시 세 줄(가상 이름·가상 소속)
EX_PEOPLE = [
    ('가나상사', '영업팀', '홍길동', 100000, None),
    ('가나상사', '영업팀', '김영희', 50000, 30000),
    ('개인', None, '이철수', 30000, None),
]
for k, (org, dept, name, put, more) in enumerate(EX_PEOPLE):
    r = P_FIRST + k
    wp[f'B{r}'], wp[f'C{r}'], wp[f'D{r}'], wp[f'E{r}'] = org, dept, name, put
    if more is not None:
        wp[f'F{r}'] = more
    wp[f'I{r}'] = EXAMPLE
example_grey(wp, f'A{P_FIRST}:I{P_LAST}', 'I')
wp.freeze_panes = f'A{P_FIRST}'
wp.auto_filter.ref = f'A3:I{P_LAST}'   # 머리줄 ▼ — 소속에서 회사 하나만 골라 월말에 보여 주기(홈페이지 '회사가 맡긴 돈이라면' 절)
a4(wp, title_rows='3:3')

# ─────────────────────────────── 3. 사용 기록 ───────────────────────────────
wu = wb.create_sheet('사용 기록')
for col, w in zip('ABCDE', [14, 15, 13, 20, 30]):
    wu.column_dimensions[col].width = w
wu['A1'] = '사용 기록 — 쓸 때마다 한 줄씩'
wu['A1'].font = f(15, True, NAVY)
wu['A1'].alignment = Alignment(vertical='center')
wu.merge_cells('A1:C1')
wu['D1'] = '이름은 칸을 눌러 목록에서 고르세요'
wu['D1'].font = f(10, color=MUTED)
wu['D1'].alignment = Alignment(horizontal='right', vertical='center')
wu.merge_cells('D1:E1')
wu.row_dimensions[1].height = 30

wu['A2'] = '합계'
wu['A2'].font = f(12, True)
wu['A2'].alignment = Alignment(horizontal='right', vertical='center')
wu.merge_cells('A2:B2')
wu['C2'] = f'=SUM(C{U_FIRST}:C{U_LAST})'
wu['C2'].number_format = MONEY
wu['C2'].font = f(12, True)
wu['C2'].alignment = Alignment(horizontal='right', vertical='center')
wu['D2'] = '명단에 없는 이름의 쓴 돈'
wu['D2'].font = f(10, color=MUTED)
wu['D2'].alignment = Alignment(horizontal='right', vertical='center', wrap_text=True)
wu['E2'] = f'=C2-{SP}!G2'
wu['E2'].number_format = '#,##0;[Red]-#,##0;"0 (정상)"'
wu['E2'].font = f(11, True)
wu['E2'].alignment = Alignment(horizontal='left', vertical='center')
for col in 'ABCDE':
    wu[f'{col}2'].border = Border(top=thin, bottom=thin)
    wu[f'{col}2'].fill = fill(TINT)
wu.row_dimensions[2].height = 30
# 0이 아니면 빨간 글씨(서식 '0 (정상)'과 짝)
wu.conditional_formatting.add('E2', FormulaRule(formula=['$E$2<>0'], font=Font(color='C00000', bold=True)))

header_row(wu, 3, ['날짜', '이름', '쓴 돈', '확인(서명)', '메모'])
for k in range(N_USES):
    r = U_FIRST + k
    wu.row_dimensions[r].height = 22
    for col in 'ABCDE':
        c = wu[f'{col}{r}']
        c.border = GRID
        c.font = f(11)
        c.alignment = Alignment(vertical='center', horizontal='center' if col == 'A' else ('right' if col == 'C' else 'left'))
    wu[f'A{r}'].number_format = 'yyyy-mm-dd'
    wu[f'C{r}'].number_format = MONEY

EX_USES = [(date(2026, 12, 1), '홍길동', 9000), (date(2026, 12, 2), '김영희', 12000),
           (date(2026, 12, 3), '이철수', 6000), (date(2026, 12, 4), '홍길동', 8000)]
for k, (d, name, amt) in enumerate(EX_USES):
    r = U_FIRST + k
    wu[f'A{r}'], wu[f'B{r}'], wu[f'C{r}'], wu[f'E{r}'] = d, name, amt, EXAMPLE
example_grey(wu, f'A{U_FIRST}:E{U_LAST}', 'E')

dv = DataValidation(type='list', formula1=f'{SP}!$D${P_FIRST}:$D${P_LAST}', allow_blank=True,
                    showErrorMessage=True, errorStyle='stop',
                    errorTitle='명단에 없는 이름이에요',
                    error='[명단·잔액] 시트에 먼저 이름을 적은 뒤, 이 칸을 눌러 목록에서 고르세요.',
                    showInputMessage=True, promptTitle='이름 고르기', prompt='칸 오른쪽 ▼를 눌러 명단에서 고르세요.')
dv.add(f'B{U_FIRST}:B{U_LAST}')
wu.add_data_validation(dv)
wu.freeze_panes = f'A{U_FIRST}'
wu.auto_filter.ref = f'A3:E{U_LAST}'   # 이름·날짜로 골라 보기
a4(wu, title_rows='3:3')

# ─────────────────────────────── 4. 앱으로 옮기기 ───────────────────────────────
# 첫 줄이 정확히 소속|부서|이름|금액. 다른 칸·다른 줄은 두지 않는다(CSV로 저장하면 그대로 나간다).
wa = wb.create_sheet('앱으로 옮기기')
for col, w in zip('ABCD', [16, 14, 14, 13]):
    wa.column_dimensions[col].width = w
header_row(wa, 1, ['소속', '부서', '이름', '금액'])
wa.row_dimensions[1].height = 24
for k in range(N_PEOPLE):
    r, s = 2 + k, P_FIRST + k
    skip = f'OR({SP}!$D{s}="",N({SP}!$H{s})<=0)'   # 이름이 없거나 남은 돈이 0원 이하 → 빈 줄
    wa[f'A{r}'] = f'=IF({skip},"",TRIM({SP}!$B{s}&""))'
    wa[f'B{r}'] = f'=IF({skip},"",IF(TRIM({SP}!$C{s}&"")="","기타",TRIM({SP}!$C{s}&"")))'
    wa[f'C{r}'] = f'=IF({skip},"",TRIM({SP}!$D{s}&""))'
    wa[f'D{r}'] = f'=IF({skip},"",{SP}!$H{s})'
    wa[f'D{r}'].number_format = '0'           # 쉼표 없는 숫자 — CSV에 91000 그대로 나간다
    for col in 'ABCD':
        wa[f'{col}{r}'].font = f(11)
        wa[f'{col}{r}'].border = GRID
wa.freeze_panes = 'A2'
a4(wa, title_rows='1:1')

wb.active = 0
OUT.parent.mkdir(parents=True, exist_ok=True)
wb.save(OUT)
print(f'만들었어요: {OUT} ({OUT.stat().st_size:,} bytes)')
