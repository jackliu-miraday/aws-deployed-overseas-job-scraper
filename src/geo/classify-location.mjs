/**
 * Step 3: 海外岗位地域解析与 Q3 B 方案分级器
 *
 * 业务铁律：
 * 1. 港澳台（HK/MO/TW）计入海外岗位（OVERSEAS_HMT），必须先于 China/CN 匹配，
 *    严防 "Hong Kong, China" 等字符串被误杀为境内岗。
 * 2. CA（加州 vs 加拿大）、IN（印第安纳 vs 印度）缩写消歧。
 * 3. Q3 B 方案三级输出：
 *    - A_CORE_OVERSEAS: 明确海外国家/城市（含港澳台）或海外限定 Remote（Remote - US/EMEA）
 *    - B_EXT_OVERSEAS: 无地域限制全英文 Global Remote，或大陆 Base 但标题/JD 明确外派/常驻海外
 *    - REJECT_DOMESTIC: 大陆限定 Remote（中国远程）及大陆境内坐班岗
 */

const HMT_PATTERNS = [
  { code: 'HK', re: /\b(hong\s*kong|hk|hksar)\b|香港/i },
  { code: 'MO', re: /\b(macau|macao|mo|mosar)\b|澳门|澳門/i },
  { code: 'TW', re: /\b(taiwan|taipei|hsinchu|taichung|kaohsiung|tainan|new\s*taipei)\b|台湾|台灣|台北|新竹|台中|高雄/i },
];

const US_STATE_CODES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
]);

const OVERSEAS_COUNTRIES = [
  ['US', /\b(united\s*states|usa|u\.s\.a\.?|u\.s\.|america)\b|美国|美國/i],
  ['GB', /\b(united\s*kingdom|uk|great\s*britain|england|scotland|london|manchester|edinburgh)\b|英国|英國|伦敦/i],
  ['CA', /\b(canada|toronto|vancouver|montreal|ottawa|calgary|waterloo)\b|加拿大/i],
  ['DE', /\b(germany|deutschland|berlin|munich|münchen|frankfurt|hamburg|düsseldorf|stuttgart)\b|德国|德國/i],
  ['FR', /\b(france|paris|lyon|marseille)\b|法国|法國/i],
  ['NL', /\b(netherlands|holland|amsterdam|rotterdam|eindhoven|utrecht)\b|荷兰|荷蘭/i],
  ['IE', /\b(ireland|dublin|cork)\b|爱尔兰|愛爾蘭/i],
  ['ES', /\b(spain|madrid|barcelona)\b|西班牙/i],
  ['IT', /\b(italy|milan|rome|turin)\b|意大利/i],
  ['CH', /\b(switzerland|zurich|zürich|geneva|basel)\b|瑞士/i],
  ['SE', /\b(sweden|stockholm|gothenburg)\b|瑞典/i],
  ['PL', /\b(poland|warsaw|krakow)\b|波兰/i],
  ['SG', /\b(singapore)\b|新加坡/i],
  ['MY', /\b(malaysia|kuala\s*lumpur|penang|johor|selangor)\b|马来西亚|馬來西亞/i],
  ['JP', /\b(japan|tokyo|osaka|yokohama|fukuoka)\b|日本|东京/i],
  ['KR', /\b(south\s*korea|korea|seoul|pangyo|busan)\b|韩国|韓國|首尔/i],
  ['AU', /\b(australia|sydney|melbourne|brisbane|perth)\b|澳大利亚|澳洲/i],
  ['NZ', /\b(new\s*zealand|auckland|wellington)\b|新西兰/i],
  ['ID', /\b(indonesia|jakarta|bandung|surabaya)\b|印度尼西亚|印尼/i],
  ['TH', /\b(thailand|bangkok)\b|泰国/i],
  ['VN', /\b(vietnam|viet\s*nam|ho\s*chi\s*minh|hanoi|bac\s*ninh)\b|越南/i],
  ['PH', /\b(philippines|manila|taguig|makati|cebu)\b|菲律宾/i],
  ['IN', /\b(india|bangalore|bengaluru|mumbai|delhi|hyderabad|gurgaon|pune|chennai)\b|印度/i],
  ['AE', /\b(united\s*arab\s*emirates|uae|dubai|abu\s*dhabi)\b|阿联酋|迪拜/i],
  ['SA', /\b(saudi\s*arabia|riyadh|jeddah)\b|沙特/i],
  ['MX', /\b(mexico|mexico\s*city|monterrey|guadalajara)\b|墨西哥/i],
  ['BR', /\b(brazil|são\s*paulo|sao\s*paulo|rio\s*de\s*janeiro)\b|巴西/i],
  ['EU', /\b(emea|europe|european\s*union|eu|apac|latam|sea|southeast\s*asia|north\s*america)\b|欧洲|北美|东南亚/i],
];

const US_CITIES_RE = /\b(san\s*francisco|los\s*angeles|san\s*jose|san\s*diego|palo\s*alto|mountain\s*view|santa\s*clara|irvine|seattle|bellevue|new\s*york|nyc|boston|austin|dallas|houston|chicago|atlanta|miami|denver|phoenix|detroit|charlotte|raleigh|morrisville|silicon\s*valley|bay\s*area)\b/i;

const DOMESTIC_CN_RE = /\b(china|prc|mainland\s*china|beijing|shanghai|shenzhen|guangzhou|hangzhou|chengdu|nanjing|wuhan|xi'?an|suzhou|tianjin|chongqing|changsha|hefei|ningbo|xiamen|qingdao|dalian|zhengzhou|jinan|fuzhou|kunming|zhuhai|dongguan|foshan|wuxi)\b|中国|中國|北京|上海|深圳|广州|杭州|成都|南京|武汉|西安|苏州|天津|重庆|长沙|合肥|宁波|厦门|青岛|大连|郑州|济南|福州|珠海|东莞|佛山|无锡/i;

const GLOBAL_REMOTE_RE = /\b(global\s*remote|remote\s*[-(]\s*global|worldwide|anywhere|work\s*from\s*anywhere)\b/i;
const REMOTE_RE = /\bremote\b|远程/i;
const EXPAT_RE = /(常驻海外|外派海外|驻外|派驻|expat|overseas\s*assignment|relocate\s*(to|abroad))/i;

const REGION_MAP = {
  US: '北美', CA: '北美', MX: '拉美', BR: '拉美',
  GB: '欧洲', DE: '欧洲', FR: '欧洲', NL: '欧洲', IE: '欧洲', ES: '欧洲', IT: '欧洲', CH: '欧洲', SE: '欧洲', PL: '欧洲', EU: '欧洲',
  SG: '新马', MY: '新马',
  HK: '港澳台', MO: '港澳台', TW: '港澳台',
  JP: '日韩', KR: '日韩',
  AE: '中东', SA: '中东',
  AU: '澳新', NZ: '澳新',
  TH: '东南亚其他', ID: '东南亚其他', VN: '东南亚其他', PH: '东南亚其他',
};

/**
 * Disambiguate 2-letter codes like CA (California vs Canada) and IN (Indiana vs India).
 */
function detectAmbiguousCodes(loc) {
  const found = [];
  // Check ", CA" or "CA, US" or "CA 94..."
  if (/(?:,\s*|\b)CA(?:\b|\s+\d{5})/i.test(loc)) {
    if (/\b(us|usa|united\s*states|california)\b/i.test(loc) || US_CITIES_RE.test(loc) || /\bCA\s+\d{5}\b/.test(loc)) {
      found.push('US');
    } else if (/\bcanada\b/i.test(loc)) {
      found.push('CA');
    } else if (/^[A-Za-z\s.-]+,\s*CA$/i.test(loc.trim())) {
      // "City, CA" without Canada almost always means California, US in ATS/LinkedIn
      found.push('US');
    }
  }
  if (/(?:,\s*|\b)IN(?:\b|\s+\d{5})/i.test(loc)) {
    if (/\b(us|usa|united\s*states|indiana|indianapolis)\b/i.test(loc) || /\bIN\s+\d{5}\b/.test(loc)) {
      found.push('US');
    } else if (/^[A-Za-z\s.-]+,\s*IN$/i.test(loc.trim())) {
      // Could be Indiana; check if Indian city is absent -> default US if ", IN"
      found.push('US');
    }
  }
  // Other ", XX" US state codes
  const m = loc.match(/,\s*([A-Z]{2})(?:\b|\s+\d{5})/);
  if (m && US_STATE_CODES.has(m[1]) && m[1] !== 'CA' && m[1] !== 'IN') {
    found.push('US');
  }
  return found;
}

/**
 * Classify a job posting's location & Q3 tier.
 * @param {{ location?: string|null, title?: string|null, description?: string|null }} job
 */
export function classifyJobLocation(job = {}) {
  const rawLoc = String(job.location || '').trim();
  const title = String(job.title || '').trim();
  const desc = String(job.description || '').trim();
  const combinedText = `${title} ${desc}`;

  const countries = new Set();
  let geoClass = 'UNKNOWN';

  // 1. HMT FIRST (prevent "Hong Kong, China" false domestic match)
  for (const h of HMT_PATTERNS) {
    if (h.re.test(rawLoc)) {
      countries.add(h.code);
      geoClass = 'OVERSEAS_HMT';
    }
  }

  // 2. Explicit overseas countries & US cities & disambiguated codes
  for (const [code, re] of OVERSEAS_COUNTRIES) {
    if (re.test(rawLoc)) {
      countries.add(code);
      if (geoClass === 'UNKNOWN') geoClass = 'OVERSEAS_FOREIGN';
    }
  }
  if (US_CITIES_RE.test(rawLoc)) {
    countries.add('US');
    if (geoClass === 'UNKNOWN') geoClass = 'OVERSEAS_FOREIGN';
  }
  for (const code of detectAmbiguousCodes(rawLoc)) {
    countries.add(code);
    if (geoClass === 'UNKNOWN') geoClass = 'OVERSEAS_FOREIGN';
  }

  const hasOverseasGeo = countries.size > 0;
  const hasDomesticCn = !hasOverseasGeo && DOMESTIC_CN_RE.test(rawLoc);
  const isRemote = REMOTE_RE.test(rawLoc) || REMOTE_RE.test(title);
  const isGlobalRemote = !hasDomesticCn && GLOBAL_REMOTE_RE.test(`${rawLoc} ${title}`);
  const isExpat = EXPAT_RE.test(combinedText);

  let tier = 'REJECT_DOMESTIC';
  let tierLabel = '剔除_大陆境内岗';

  if (hasOverseasGeo) {
    tier = 'A_CORE_OVERSEAS';
    tierLabel = 'A级_明确海外办公或海外限定Remote';
  } else if (hasDomesticCn) {
    geoClass = 'DOMESTIC_CN';
    if (isExpat && !/中国远程|remote\s*[-(]\s*china/i.test(`${rawLoc} ${title}`)) {
      tier = 'B_EXT_OVERSEAS';
      tierLabel = 'B级_Global_Remote或国内Base常驻外派';
    }
  } else if (isGlobalRemote || (isRemote && !hasDomesticCn && /^remote$/i.test(rawLoc))) {
    // Pure English "Remote" or "Global Remote" with no China restriction
    if (!/[\u4e00-\u9fff]/.test(title)) {
      geoClass = 'GLOBAL_REMOTE';
      tier = 'B_EXT_OVERSEAS';
      tierLabel = 'B级_Global_Remote或国内Base常驻外派';
    }
  }

  const focusRegions = [...new Set([...countries].map((c) => REGION_MAP[c]).filter(Boolean))];

  return {
    geoClass,
    tier,
    tierLabel,
    isOverseas: tier === 'A_CORE_OVERSEAS' || tier === 'B_EXT_OVERSEAS',
    countries: [...countries],
    focusRegions,
  };
}
