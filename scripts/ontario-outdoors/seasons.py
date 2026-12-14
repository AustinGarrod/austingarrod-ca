"""Expand Ministry civil-date phrases into inclusive ISO dates. Never guess a season."""
from calendar import monthrange, month_name, day_name
from datetime import date, timedelta
import re

MONTHS = {name[:3].lower(): i for i, name in enumerate(month_name) if i}
WEEKDAYS = {name[:3].lower(): i for i, name in enumerate(day_name)}
ORDINAL = {'first': 1, 'second': 2, 'third': 3, 'fourth': 4, '1st': 1,
           '2nd': 2, '3rd': 3, '4th': 4, '5th': 5}
MONTH = r'(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
DAY = r'(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)'


def endpoint(text, year):
    text = text.strip().removeprefix('the ').strip()
    if text == 'labour day':
        return endpoint('first monday in september', year)
    if text == 'family day (ontario)':
        return endpoint('third monday in february', year)
    if m := re.fullmatch(rf'({DAY}|day) (before|after) (.+)', text):
        step = 1 if m[2] == 'after' else -1
        anchor = endpoint(m[3], year)
        days = 1 if m[1] == 'day' else (step * (WEEKDAYS[m[1][:3]] - anchor.weekday())) % 7 or 7
        return anchor + timedelta(days=step * days)
    if m := re.fullmatch(rf'last day (?:in|of) ({MONTH})', text):
        month = MONTHS[m[1][:3]]
        return date(year, month, monthrange(year, month)[1])
    if m := re.fullmatch(rf'({MONTH})\s*(\d{{1,2}})', text):
        return date(year, MONTHS[m[1][:3]], int(m[2]))
    if m := re.fullmatch(rf'(\w+) ({DAY}) (?:in|of) ({MONTH})', text):
        first = date(year, MONTHS[m[3][:3]], 1)
        weekday = WEEKDAYS[m[2][:3]]
        day = 1 + (weekday - first.weekday()) % 7 + 7 * (ORDINAL[m[1]] - 1)
        return first.replace(day=day)
    raise ValueError(text)


def season(raw, year):
    """Return the meaning of the listed windows, separately from the source text."""
    s = ' '.join(raw.lower().replace('–', '-').replace('—', '-').replace('.', '').split())
    if s in ('refer to zone-wide seasons and limits', 'refer to zone wide seasons and limits'):
        return 'inherit', []
    s = re.sub(r'^fish sanctuary\s*-\s*', '', s)
    s = re.sub(r'^no fishing\s*-\s*', 'no fishing from ', s)
    if s == 'no fishing from closed all year':
        s = 'closed all year'
    if s in ('closed all year', 'lake trout closed all year',
             'closed to angling all year contact dryden mnrf office for more details'):
        return 'closed', [[f'{year}-01-01', f'{year}-12-31']]
    if s == 'open all year':
        return 'open', [[f'{year}-01-01', f'{year}-12-31']]
    kind = 'closed' if s.startswith(('no fishing', 'closed')) else 'open'
    if s.startswith('closed to night fishing from '):
        s = s.removeprefix('closed to night fishing from ').split(' (')[0]
        kind = 'restricted'
    s = re.sub(r'^(?:closed to all species from |no fishing (?:from )?|open (?:from )?|from )', '', s)
    if s.startswith('extended fall season (') and s.endswith(')'):
        s = s[len('extended fall season ('):-1]
    windows = []
    for phrase in re.split(r',?\s*(?:&|\band\b|,)\s*(?:from )?', s):
        try:
            start, end = [endpoint(x, year) for x in re.split(r'\s*-\s*|\s+to\s+', phrase)]
            if start > end:
                raise ValueError('reversed dates')
            windows.append([start.isoformat(), end.isoformat()])
        except (ValueError, KeyError):
            return 'unknown', []
    return kind, windows
