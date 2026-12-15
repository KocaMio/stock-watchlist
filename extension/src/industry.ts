import { loadState, saveState } from "./store";
import { isFuturesSymbol } from "./quotes";

const INDUSTRY_NAMES: Record<string, string> = {
  "01": "水泥工業", "02": "食品工業", "03": "塑膠工業", "04": "紡織纖維",
  "05": "電機機械", "06": "電器電纜", "08": "玻璃陶瓷", "09": "造紙工業",
  "10": "鋼鐵工業", "11": "橡膠工業", "12": "汽車工業", "14": "建材營造",
  "15": "航運業", "16": "觀光餐旅", "17": "金融保險", "18": "貿易百貨",
  "20": "其他業", "21": "化學工業", "22": "生技醫療", "23": "油電燃氣",
  "24": "半導體業", "25": "電腦及週邊設備", "26": "光電業", "27": "通信網路業",
  "28": "電子零組件業", "29": "電子通路業", "30": "資訊服務業", "31": "其他電子業",
  "32": "文化創意業", "33": "農業科技業", "34": "電子商務業", "35": "綠能環保",
  "36": "數位雲端", "37": "運動休閒", "38": "居家生活", "91": "存託憑證",
};

let refreshing: Promise<void> | null = null;

async function fetchSource(url: string, codeField: string, industryField: string): Promise<Record<string, string>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data)) throw new Error("格式改變");
    const map: Record<string, string> = {};
    for (const entry of data) {
      if (typeof entry !== "object" || entry == null) continue;
      const rec = entry as Record<string, unknown>;
      const code = rec[codeField];
      const industry = rec[industryField];
      if (typeof code === "string" && typeof industry === "string" && code.trim() && industry.trim()) {
        map[code.trim()] = industry.trim();
      }
    }
    return map;
  } finally {
    clearTimeout(timer);
  }
}

/** 背景更新產業對照表（24 小時一次），不擋報價顯示。 */
export function ensureIndustryFresh(): void {
  if (refreshing) return;
  refreshing = (async () => {
    const state = await loadState();
    if (state.industry && Date.now() - state.industry.fetchedAt < 24 * 60 * 60_000) return;
    const [listed, otc] = await Promise.allSettled([
      fetchSource("https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "公司代號", "產業別"),
      fetchSource("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "SecuritiesCompanyCode", "SecuritiesIndustryCode"),
    ]);
    if (listed.status === "rejected" && otc.status === "rejected") return;
    state.industry = {
      listed: listed.status === "fulfilled" ? listed.value : (state.industry?.listed ?? {}),
      otc: otc.status === "fulfilled" ? otc.value : (state.industry?.otc ?? {}),
      fetchedAt: Date.now(),
    };
    await saveState(state);
  })()
    .catch(() => undefined)
    .finally(() => {
      refreshing = null;
    });
}

export function industryFor(
  item: { code: string; symbol: string },
  instrumentType: string,
  cache: { listed: Record<string, string>; otc: Record<string, string> } | null,
): { code: string | null; name: string | null } {
  if (isFuturesSymbol(item.symbol) || instrumentType === "FUTURE") return { code: null, name: null };
  const isTw = item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO");
  if (!isTw || instrumentType === "INDEX" || instrumentType === "ETF") return { code: "ETF", name: "ETF／其他" };
  const code = item.symbol.endsWith(".TWO")
    ? (cache?.otc[item.code] ?? cache?.listed[item.code])
    : (cache?.listed[item.code] ?? cache?.otc[item.code]);
  if (code && INDUSTRY_NAMES[code]) return { code, name: INDUSTRY_NAMES[code] };
  if (/^00/.test(item.code)) return { code: "ETF", name: "ETF／其他" };
  return { code: null, name: null };
}
