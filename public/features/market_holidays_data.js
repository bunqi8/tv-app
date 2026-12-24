/* Versioned Append-Only Multi-Year Holiday Archive (`window.TVMarketHolidaysData`).
 * POLICY: APPEND-ONLY — historical holidays are NEVER deleted.
 * Persisted permanently in GitHub + Hugging Face Space (mirrored to public/data/market_holidays_archive.json).
 * Updated via `scripts/sync_holidays.py` — zero runtime API calls, IDB SHA-cached via asset manifest. */
(function (root) {
    'use strict';

    const DATA = {
        schema: 'tv_market_holidays_v1',
        policy: 'append_only_never_delete',
        verified_at: '2026-12-25',
        sources: {
            NSE_BSE: {
                label: 'NSE & BSE Official Holiday Circulars (FYERS Equity/F&O)',
                url: 'https://www.nseindia.com/resources/exchange-communication-holidays',
                verified_years: [2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027],
                notes: 'Capital Market & F&O weekday holidays (2020–2027). Diwali Laxmi Pujan holds a separate Muhurat Trading session.',
            },
            MCX: {
                label: 'MCX Official Circulars (FYERS Commodities Morning & Evening)',
                url: 'https://www.mcxindia.com/market-operations/trading-survelliance/trading-holidays',
                verified_years: [2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027],
                notes: 'Morning: 09:00–17:00 IST. Evening: 17:00–23:30 IST (US DST) / 23:55 IST (winter).',
            },
            METALS_ENERGY: {
                label: 'CME Group / ICE Standard Holiday Schedule (MT5 Metals & Energy)',
                url: 'https://www.cmegroup.com/tools-information/holiday-calendar.html',
                verified_years: Array.from({ length: 27 }, (_, i) => 2004 + i),
                notes: 'Algorithmic US federal + Easter Good Friday + Dec 24 (13:45 ET) early close (2004–2030). Prop firms may vary ±15m.',
            },
            US_INDICES: {
                label: 'CME Group Equity Index Schedule (MT5 Indices)',
                url: 'https://www.cmegroup.com/tools-information/holiday-calendar.html',
                verified_years: Array.from({ length: 27 }, (_, i) => 2004 + i),
                notes: 'Algorithmic US federal + Good Friday + Dec 24 / Black Friday (13:15 ET) early closes (2004–2030).',
            },
            FOREX: {
                label: 'Global Interbank FX Standard (MT5 Forex)',
                url: 'https://www.cmegroup.com/tools-information/holiday-calendar.html',
                verified_years: Array.from({ length: 27 }, (_, i) => 2004 + i),
                notes: 'Observed Dec 25 and Jan 1 only (2004–2030); Christmas Eve remains open with thin liquidity.',
            },
            CRYPTO: {
                label: '24/7 Spot & Perpetual Crypto Markets',
                url: '',
                verified_years: Array.from({ length: 27 }, (_, i) => 2004 + i),
                notes: 'No scheduled market holidays.',
            },
        },
        NSE_BSE: {
            2020: {
                '20200221': 'Mahashivratri', '20200310': 'Holi', '20200402': 'Shri Ram Navami',
                '20200406': 'Shri Mahavir Jayanti', '20200410': 'Good Friday', '20200414': 'Dr. B.R. Ambedkar Jayanti',
                '20200501': 'Maharashtra Day', '20200525': 'Id-Ul-Fitr (Ramadan Eid)', '20201002': 'Mahatma Gandhi Jayanti',
                '20201116': 'Diwali-Balipratipada', '20201130': 'Guru Nanak Jayanti', '20201225': 'Christmas',
            },
            2021: {
                '20210126': 'Republic Day', '20210311': 'Mahashivratri', '20210329': 'Holi',
                '20210402': 'Good Friday', '20210414': 'Dr. B.R. Ambedkar Jayanti', '20210421': 'Shri Ram Navami',
                '20210513': 'Id-Ul-Fitr (Ramadan Eid)', '20210721': 'Bakri Id', '20210819': 'Muharram',
                '20210910': 'Ganesh Chaturthi', '20211015': 'Dussehra', '20211105': 'Diwali-Balipratipada',
                '20211119': 'Guru Nanak Jayanti',
            },
            2022: {
                '20220126': 'Republic Day', '20220301': 'Mahashivratri', '20220318': 'Holi',
                '20220414': 'Dr. B.R. Ambedkar Jayanti / Mahavir Jayanti', '20220415': 'Good Friday', '20220503': 'Id-Ul-Fitr (Ramadan Eid)',
                '20220809': 'Muharram', '20220815': 'Independence Day', '20220831': 'Ganesh Chaturthi',
                '20221005': 'Dussehra', '20221026': 'Diwali-Balipratipada', '20221108': 'Guru Nanak Jayanti',
            },
            2023: {
                '20230126': 'Republic Day', '20230307': 'Holi', '20230330': 'Shri Ram Navami',
                '20230404': 'Shri Mahavir Jayanti', '20230407': 'Good Friday', '20230414': 'Dr. B.R. Ambedkar Jayanti',
                '20230501': 'Maharashtra Day', '20230628': 'Bakri Id', '20230815': 'Independence Day',
                '20230919': 'Ganesh Chaturthi', '20231002': 'Mahatma Gandhi Jayanti', '20231024': 'Dussehra',
                '20231114': 'Diwali-Balipratipada', '20231127': 'Guru Nanak Jayanti', '20231225': 'Christmas',
            },
            2024: {
                '20240126': 'Republic Day', '20240308': 'Mahashivratri', '20240325': 'Holi',
                '20240329': 'Good Friday', '20240411': 'Id-Ul-Fitr (Ramadan Eid)', '20240417': 'Shri Ram Navami',
                '20240501': 'Maharashtra Day', '20240617': 'Bakri Id', '20240717': 'Muharram',
                '20240815': 'Independence Day / Parsi New Year', '20241002': 'Mahatma Gandhi Jayanti',
                '20241115': 'Guru Nanak Jayanti', '20241225': 'Christmas',
            },
            2025: {
                '20250226': 'Mahashivratri', '20250314': 'Holi', '20250331': 'Id-Ul-Fitr (Ramadan Eid)',
                '20250410': 'Shri Mahavir Jayanti', '20250414': 'Dr. B.R. Ambedkar Jayanti', '20250418': 'Good Friday',
                '20250501': 'Maharashtra Day', '20250815': 'Independence Day', '20250827': 'Ganesh Chaturthi',
                '20251002': 'Mahatma Gandhi Jayanti / Dussehra', '20251022': 'Diwali-Balipratipada',
                '20251105': 'Guru Nanak Jayanti', '20251225': 'Christmas',
            },
            2026: {
                '20260126': 'Republic Day', '20260303': 'Holi', '20260326': 'Shri Ram Navami',
                '20260331': 'Shri Mahavir Jayanti', '20260403': 'Good Friday', '20260414': 'Dr. B.R. Ambedkar Jayanti',
                '20260501': 'Maharashtra Day', '20260528': 'Bakri Id', '20260626': 'Muharram',
                '20260914': 'Ganesh Chaturthi', '20261002': 'Mahatma Gandhi Jayanti', '20261020': 'Dussehra',
                '20261110': 'Diwali-Balipratipada', '20261124': 'Guru Nanak Jayanti', '20261225': 'Christmas',
            },
            2027: {
                '20270126': 'Republic Day', '20270310': 'Id-Ul-Fitr (Ramadan Eid)', '20270322': 'Holi',
                '20270326': 'Good Friday', '20270414': 'Dr. B.R. Ambedkar Jayanti', '20270415': 'Shri Ram Navami',
                '20270419': 'Shri Mahavir Jayanti', '20270517': 'Bakri Id', '20270616': 'Muharram',
            },
        },
        NSE_BSE_SPECIAL: {
            '20200201': { name: 'Union Budget Day (Saturday Live)', session: '0915-1530' },
            '20201114': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915', note: 'Pre-open 18:00–18:15 IST' },
            '20211104': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915', note: 'Pre-open 18:00–18:15 IST' },
            '20221024': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915', note: 'Pre-open 18:00–18:15 IST' },
            '20231112': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915', note: 'Pre-open 18:00–18:15 IST' },
            '20240120': { name: 'Special Live Session · DR Site Switch', session: '0915-1000,1130-1230' },
            '20240302': { name: 'Special Live Session · DR Site Switch', session: '0915-1000,1130-1230' },
            '20240518': { name: 'Special Live Session · DR Site Switch', session: '0915-1000,1130-1230' },
            '20241101': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1800-1900', note: 'Pre-open 17:45–18:00 IST' },
            '20250201': { name: 'Union Budget Day (Saturday Live)', session: '0915-1530' },
            '20251021': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1345-1445', note: 'Pre-open 13:30–13:45 IST' },
            '20260201': { name: 'Union Budget Day (Sunday Live)', session: '0915-1530' },
            '20261108': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1420-1540', note: 'Pre-open 14:05–14:15 IST' },
            '20271029': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '', note: 'Exact Muhurat timings pending exchange circular' },
        },
        MCX_SPECIAL: {
            '20200201': { name: 'Union Budget Day (Saturday Live)', session: '0900-1700' },
            '20201114': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915' },
            '20211104': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915' },
            '20221024': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915' },
            '20231112': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1815-1915' },
            '20241101': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1800-1900' },
            '20250201': { name: 'Union Budget Day (Saturday Live)', session: '0900-1700' },
            '20251021': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1345-1445' },
            '20260201': { name: 'Union Budget Day (Sunday Live)', session: '0900-1700' },
            '20261108': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '1420-1530' },
            '20271029': { name: 'Diwali Laxmi Pujan · Muhurat Trading', session: '', note: 'Exact Muhurat timings pending exchange circular' },
        },
        MCX: {
            2020: {
                full: { '20200410': 'Good Friday', '20201002': 'Mahatma Gandhi Jayanti', '20201225': 'Christmas' },
                mornOnly: { '20200101': "New Year's Day (Evening closed)" },
                eveOnly: {
                    '20200221': 'Mahashivratri (Morning closed)', '20200310': 'Holi (Morning closed)',
                    '20200402': 'Shri Ram Navami (Morning closed)', '20200406': 'Shri Mahavir Jayanti (Morning closed)',
                    '20200414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)', '20200501': 'Maharashtra Day (Morning closed)',
                    '20200525': 'Id-Ul-Fitr (Morning closed)', '20201116': 'Diwali-Balipratipada (Morning closed)',
                    '20201130': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2021: {
                full: { '20210126': 'Republic Day', '20210402': 'Good Friday' },
                mornOnly: { '20210101': "New Year's Day (Evening closed)" },
                eveOnly: {
                    '20210311': 'Mahashivratri (Morning closed)', '20210329': 'Holi (Morning closed)',
                    '20210414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)', '20210421': 'Shri Ram Navami (Morning closed)',
                    '20210513': 'Id-Ul-Fitr (Morning closed)', '20210721': 'Bakri Id (Morning closed)',
                    '20210819': 'Muharram (Morning closed)', '20210910': 'Ganesh Chaturthi (Morning closed)',
                    '20211015': 'Dussehra (Morning closed)',
                    '20211105': 'Diwali-Balipratipada (Morning closed)', '20211119': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2022: {
                full: { '20220126': 'Republic Day', '20220415': 'Good Friday', '20220815': 'Independence Day' },
                mornOnly: {},
                eveOnly: {
                    '20220301': 'Mahashivratri (Morning closed)', '20220318': 'Holi (Morning closed)',
                    '20220414': 'Dr. B.R. Ambedkar Jayanti / Mahavir Jayanti (Morning closed)', '20220503': 'Id-Ul-Fitr (Morning closed)',
                    '20220809': 'Muharram (Morning closed)', '20220831': 'Ganesh Chaturthi (Morning closed)',
                    '20221005': 'Dussehra (Morning closed)',
                    '20221026': 'Diwali-Balipratipada (Morning closed)', '20221108': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2023: {
                full: { '20230126': 'Republic Day', '20230407': 'Good Friday', '20230815': 'Independence Day', '20231002': 'Mahatma Gandhi Jayanti', '20231225': 'Christmas' },
                mornOnly: {},
                eveOnly: {
                    '20230307': 'Holi (Morning closed)', '20230330': 'Shri Ram Navami (Morning closed)',
                    '20230404': 'Shri Mahavir Jayanti (Morning closed)', '20230414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)',
                    '20230501': 'Maharashtra Day (Morning closed)', '20230628': 'Bakri Id (Morning closed)',
                    '20230919': 'Ganesh Chaturthi (Morning closed)', '20231024': 'Dussehra (Morning closed)',
                    '20231114': 'Diwali-Balipratipada (Morning closed)', '20231127': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2024: {
                full: { '20240126': 'Republic Day', '20240329': 'Good Friday', '20240815': 'Independence Day', '20241002': 'Mahatma Gandhi Jayanti', '20241225': 'Christmas' },
                mornOnly: {},
                eveOnly: {
                    '20240308': 'Mahashivratri (Morning closed)', '20240325': 'Holi (Morning closed)',
                    '20240411': 'Id-Ul-Fitr (Morning closed)', '20240417': 'Shri Ram Navami (Morning closed)',
                    '20240501': 'Maharashtra Day (Morning closed)', '20240520': 'Lok Sabha Elections (Morning closed)',
                    '20240617': 'Bakri Id (Morning closed)', '20240717': 'Muharram (Morning closed)',
                    '20241115': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2025: {
                full: { '20250418': 'Good Friday', '20250815': 'Independence Day', '20251002': 'Mahatma Gandhi Jayanti / Dussehra', '20251225': 'Christmas' },
                mornOnly: { '20250101': "New Year's Day (Evening closed)" },
                eveOnly: {
                    '20250226': 'Mahashivratri (Morning closed)', '20250314': 'Holi (Morning closed)',
                    '20250331': 'Id-Ul-Fitr (Morning closed)', '20250410': 'Shri Mahavir Jayanti (Morning closed)',
                    '20250414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)', '20250501': 'Maharashtra Day (Morning closed)',
                    '20250827': 'Ganesh Chaturthi (Morning closed)', '20251022': 'Diwali-Balipratipada (Morning closed)',
                    '20251105': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2026: {
                full: { '20260126': 'Republic Day', '20260403': 'Good Friday', '20261002': 'Mahatma Gandhi Jayanti', '20261225': 'Christmas' },
                mornOnly: { '20260101': "New Year's Day (Evening closed)" },
                eveOnly: {
                    '20260115': 'Municipal Election (Morning closed)', '20260303': 'Holi (Morning closed)',
                    '20260326': 'Shri Ram Navami (Morning closed)', '20260331': 'Shri Mahavir Jayanti (Morning closed)',
                    '20260414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)', '20260501': 'Maharashtra Day (Morning closed)',
                    '20260528': 'Bakri Id (Morning closed)', '20260626': 'Muharram (Morning closed)',
                    '20260914': 'Ganesh Chaturthi (Morning closed)', '20261020': 'Dussehra (Morning closed)',
                    '20261110': 'Diwali-Balipratipada (Morning closed)', '20261124': 'Guru Nanak Jayanti (Morning closed)',
                },
            },
            2027: {
                full: { '20270126': 'Republic Day', '20270326': 'Good Friday' },
                mornOnly: { '20270101': "New Year's Day (Evening closed)" },
                eveOnly: {
                    '20270310': 'Id-Ul-Fitr (Morning closed)', '20270322': 'Holi (Morning closed)',
                    '20270414': 'Dr. B.R. Ambedkar Jayanti (Morning closed)', '20270415': 'Shri Ram Navami (Morning closed)',
                    '20270419': 'Shri Mahavir Jayanti (Morning closed)', '20270517': 'Bakri Id (Morning closed)',
                    '20270616': 'Muharram (Morning closed)',
                },
            },
        },
    };

    if (root) root.TVMarketHolidaysData = DATA;
    if (typeof module !== 'undefined' && module.exports) module.exports = DATA;
})(typeof window !== 'undefined' ? window : globalThis);
