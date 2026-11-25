// Redaction core: rule detectors + merging model spans + placeholder mapping.
// Pure functions, no Firebase import, so it can be unit-tested in Node.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const TYPES = ["PERSON", "ORG", "EMAIL", "PHONE", "MONEY", "ACCOUNT", "ID", "ADDRESS", "DOB", "SECRET", "USER", "HOST", "HEALTH", "LEGAL", "DEAL", "PRIVATE", "PROJECT", "HIDDEN"];
// "CUSTOM" spans come from the user's own rules and carry their replacement word in `label`.

// Fixed-format detectors: cheap, deterministic, never leave the device.
// LABEL(...) matches "Password: x", "**Password:** x", "Password - x", "CVV 731": markdown bold/italics
// between the label and the value broke the first version of these rules on a real letter.
const MD = "(?:\\*\\*|__|\\*|_)?";
// Separator optional: only for values with a strict shape (digits, dates), e.g. "CVV 731", "Ext. 2216".
const LABEL = (words) => `\\b(?:${words})(?![A-Za-z])(?=[.\\s*_:#\\-–])\\.?\\s{0,3}${MD}\\s{0,3}[:#\\-–]?\\s{0,3}${MD}\\s{0,3}(?<v>`;
// Separator required: for free-form values. Without it, prose like "change this password the first time"
// turned "the" into a password and hid every "the" in a real letter.
const LABEL_SEP = (words) => `\\b(?:${words})(?![A-Za-z])\\.?\\s{0,3}${MD}\\s{0,3}[:=]\\s{0,3}${MD}\\s{0,3}(?<v>`;
// Labels are matched FORWARD and the value is the named group "v". The first version used variable-length
// lookbehinds; on pasted code with long indentation runs they took ~8 s per 20 KB (each \s* re-scanned).
const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const SECRET_WORDS = "(?:Temporary |Temp |One-time |New )?(?:Password|Passcode|Passphrase|PIN|CVV2?|CVC|Security Code|API Key|" +
  "Secret(?: Key)?|Access (?:Token|Code)|Token|OTP)";
const ID_WORDS = "National ID(?: No| Number)?|ID (?:No|Number|Card)|Passport(?: No| Number)?|SSN|Social Security(?: No| Number)?|" +
  "Employee ID|Staff ID|Member(?:ship)? (?:No|ID|Number)|Policy (?:No|Number)|Account (?:No|Number)|Acct(?: No)?|" +
  "(?:Medical )?Record (?:No|Number)|MRN|Ref(?:erence)? (?:No|Number)|Case (?:No|Number)|Invoice (?:No|Number)|" +
  "Order (?:No|Number)|Contract (?:No|Number)|Tax ID|VAT (?:No|Number)|License (?:No|Number)|Username|User ?name|User ID|Login|" +
  "Driver['’]?s? Licen[cs]e(?: No| Number)?|Driving Licen[cs]e(?: No| Number)?|DL (?:No|Number)|" +
  "(?:Vehicle |License |Licence |Registration |Number )?Plates?(?: No| Number)?|(?:Vehicle )?Registration (?:No|Number)|VIN";
const CUR = "USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD|HKD|SGD|CNY|RMB|TWD|NTD|INR|KRW|SEK|NOK|DKK|BRL|MXN|ZAR|PLN|CZK|HUF|THB|IDR|MYR|ILS|AED|SAR";
// An amount as people write it in different countries: 4,200.50 / 1.250,00 / 1 250,00 / 1'250.00 / 5,00,000 (India)
const AMOUNT = "\\d+(?:,\\d{2,3}|[.'’]\\d{3}|[\\u00a0\\u202f ]\\d{3})*(?:[.,]\\d{1,2})?(?!\\d)";
const SCALE = "(?:\\s?(?:million|billion|thousand|mn|bn|k|K|m|M|B)\\b)?";
const digitsBetween = (lo, hi) => (v) => { const n = v.replace(/\D/g, "").length; return n >= lo && n <= hi; };
const RULES = [
  ["EMAIL", /(?<![\w.+-])(?<!:\/\/[^\s/:@]{1,64}:)[\w.+-]+@(?:[\w-]+\.)+[A-Za-z]{2,}\b/g], // not "deploy@10.12.4.27" (a login, handled below)
  ["PHONE", /(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g],
  // international numbers always start with "+": +886 938-271-604, +44 20 7946 0958, +49 30 12345678, +91 98765 43210
  ["PHONE", /\+\d{1,3}(?:[\s.-]?\(\d{1,4}\))?(?:[\s.-]?\d{1,8}){1,6}(?![\dA-Za-z])/g, digitsBetween(8, 15)],
  // national numbers start with a 0 almost everywhere outside North America: 020 7946 0958 (UK), 030 12345678 (DE),
  // 01 23 45 67 89 (FR), 03-1234-5678 (JP), 0912-345-678 (TW), 0412 345 678 (AU), 010-1234-5678 (KR).
  // Not inside dates or versions (01.02.2024 has 8 digits; 0.12.3 has no digit after the 0).
  ["PHONE", /(?<![\w.,/:-])(?:0\d{1,4}(?:[\s.-]\d{2,8}){1,4}|0[1-9]\d{7,10})(?![\w.,/:-]?\d)(?![A-Za-z])/g, digitsBetween(9, 12)], // not a commit hash
  ["PHONE", /(?<![\w(])\(0?\d{1,4}\)\s?\d{3,5}[\s.-]?\d{4}(?!\d)/g],                    // (02) 2345-6789, (11) 91234-5678
  ["PHONE", /(?<![\w.,-])1[3-9]\d(?:[\s-]?\d{4}){2}(?![\w-]?\d)(?![A-Za-z])/g],                          // China mobile 138 0013 8000
  ["PHONE", /(?<![\w.,-])[6-9]\d{4}[\s-]\d{5}(?![\w-]?\d)(?![A-Za-z])/g],                               // India mobile 98765 43210
  ["PHONE", new RegExp(LABEL("Mobile|Mob|Phone|Tel|Telephone|Cell|Fax|Ext|Extension") + "\\+?\\d(?:[\\d().-]|\\s(?=[\\d(]))*\\d" + ")", "gi")],
  // amounts: symbol or code before ($4,200.50, NT$12,000, R$ 1.234,56, €1.250,00, ₩50,000, CHF 1'250.00, EUR 48,200)
  // or after (1.250,00 €, 500 kr, 3,000円, 12 500 SEK)
  ["MONEY", new RegExp(`(?:\\b[A-Z]{1,3})?\\$\\s?${AMOUNT}${SCALE}|[€£¥₹₩₺₽₱฿₫₪₦]\\s?${AMOUNT}${SCALE}`, "g")],
  ["MONEY", new RegExp(`\\b(?:${CUR})\\s?${AMOUNT}${SCALE}`, "g")],
  ["MONEY", new RegExp(`(?<![\\d.,'’])${AMOUNT}${SCALE}\\s?(?:[€£¥₹₩₺₽₱฿₫₪₦円元]|(?:kr|zł|Kč|${CUR})\\b)`, "g")],
  // ---- national and tax IDs (before ACCOUNT so a 12-digit Aadhaar is called an ID) ----
  ["ID", /\b(?!000|666)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g],                     // US SSN / ITIN
  ["ID", /\b\d{2}-\d{7}\b/g],                                                    // US EIN
  ["ID", /\b[A-Z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g],                          // UK National Insurance
  ["ID", /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/g],                            // India PAN
  ["ID", /\b[A-Z][1289]\d{8}\b/g],                                                // Taiwan national ID / ARC
  ["ID", /\b\d{17}[\dX]\b/g],                                                     // China resident ID (may end in X)
  ["ID", /\b[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]\b/g],                    // Italy codice fiscale
  ["ID", /\b[12][\s.]?\d{2}[\s.]?(?:0[1-9]|1[0-2]|[2-9]\d)[\s.]?(?:\d{2}|2[AB])[\s.]?\d{3}[\s.]?\d{3}[\s.]?\d{2}\b/g], // France NIR
  ["ID", /\b[STFGM]\d{7}[A-Z]\b/g],                                               // Singapore NRIC / FIN
  ["ID", /\b[A-Z]{1,2}\d{6}\s?\([0-9A]\)/g],                                      // Hong Kong ID
  ["ID", /\b\d{6}-[1-4]\d{6}\b/g],                                                // Korea RRN
  ["ID", /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g],                                       // Brazil CPF
  ["ID", /\b[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d\b/g],                             // Mexico CURP
  ["ID", new RegExp(LABEL("SIN|Social Insurance(?: No| Number)?") + "\\d{3}[ -]?\\d{3}[ -]?\\d{3}\\b" + ")", "gi")], // Canada
  ["ID", new RegExp(LABEL("Aadhaar(?: No| Number)?|UIDAI|My ?Number") + "\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b" + ")", "gi")], // India, Japan
  ["ID", new RegExp(LABEL("NHS(?: No| Number)?") + "\\d{3}[ -]?\\d{3}[ -]?\\d{4}\\b" + ")", "gi")],
  ["ID", new RegExp(LABEL("DNI|NIE|NIF") + "[XYZ]?\\d{7,8}[A-Z]\\b" + ")", "gi")],
  ["ID", new RegExp(LABEL("Steuer-?ID|Steuernummer|Tax(?:payer)? (?:ID|No|Number)|TIN|ITIN|EIN|FEIN|ABN|UTR|GST(?: No| Number)?") +
    "\\d(?:[\\d/.-]|\\s(?=\\d)){6,14}\\d" + ")", "gi")],
  ["ID", new RegExp(LABEL("VAT(?: Reg(?:istration)?)?(?: No| Number| ID)?|USt-?IdNr|TVA") + "(?:[A-Z]{2,3}[ -]?)?\\d(?:[\\dA-Z.-]|\\s(?=\\d)){6,14}[\\dA-Z]" + ")", "gi")],
  ["ID", /(?:統一編號|統編|统一编号)\s{0,3}[:：]?\s{0,3}(?<v>\d{8})(?!\d)/g],                 // Taiwan business ID
  // ---- bank details ----
  ["ACCOUNT", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, (v) => (v.match(/\d/g) || []).length >= 10], // IBAN
  ["ACCOUNT", new RegExp(LABEL("SWIFT(?:\\/BIC)?(?: [Cc]ode)?|Swift(?: [Cc]ode)?|BIC(?: [Cc]ode)?") + "[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\\b" + ")", "g")],
  ["ACCOUNT", new RegExp(LABEL("Routing(?: No| Number| #)?|ABA(?: No| Number)?|RTN") + "\\d{9}\\b" + ")", "gi")],
  ["ACCOUNT", new RegExp(LABEL("Sort ?Code") + "\\d{2}[- ]?\\d{2}[- ]?\\d{2}\\b" + ")", "gi")],
  ["ACCOUNT", new RegExp(LABEL("Account|Acct|A\\/C|IBAN") + "(?=(?:[\\d -]*\\d){6})\\d[\\d-]*\\d" + ")", "gi")],
  ["ACCOUNT", /\b\d{4}[- ]\d{4}[- ]\d{3,4}(?:[- ]\d{1,4})?\b|\b\d{12,19}\b/g],
  ["ACCOUNT", /\b(?:ending(?: in)?|ends in|last four(?: digits)?)\s{1,3}(?<v>\d{4})\b/gi],
  ["ACCOUNT", new RegExp(LABEL("Expiry|Expires|Exp|Expiration(?: Date)?|Valid Thru|Valid Through") + "\\d{1,2}\\s?\\/\\s?\\d{2,4}" + ")", "gi")],
  // credentials: the value right after the label, including `backticked` values
  ["SECRET", new RegExp(LABEL_SEP(SECRET_WORDS) + "(?:`[^`\\n]+`|[^\\s`]+)" + ")", "gi")],
  ["SECRET", new RegExp(LABEL(SECRET_WORDS) + "(?:`[^`\\n]+`|(?=[^\\s`]*\\d)[^\\s`]{3,})" + ")", "gi")], // "CVV 731", "PIN 4321"
  // 密碼 / 密码 / 口令 / 驗證碼 / パスワード / 暗証番号 / 비밀번호, then a colon or equals sign (either width); the value
  // ends at a space or at CJK punctuation ("驗證碼：482193，五分鐘內有效")
  ["SECRET", /(?:密碼|密码|口令|驗證碼|验证码|PIN碼|PIN码|パスワード|暗証番号|비밀번호)\s{0,3}[:：=＝]\s{0,3}(?<v>[^\s`，。、；！？「」]+)/g],
  ["ID", /\b[A-Z]{1,4}-\d{3,}(?:-\d+)*\b|\b[A-Z]{2,4}-\d{3}-\d{3,}\b/g],
  // after a label: letters in either case with at least one digit ("AB-1234-xy" left "xy" visible; round-5 audit)
  ["ID", /\b(?:MRN|SSN|ID|No\.|number|#)(?![A-Za-z])\s{0,3}:?\s{0,3}(?<v>(?=[A-Za-z-]*\d)[A-Za-z0-9][A-Za-z0-9-]{3,})\b/g],
  ["ID", new RegExp(LABEL_SEP(ID_WORDS) + "[A-Za-z0-9][\\w.@-]*[A-Za-z0-9]" + ")", "gi")],
  ["ID", new RegExp(LABEL(ID_WORDS) + "(?=[\\w.@-]*\\d)[A-Za-z0-9][\\w.@-]{2,}[A-Za-z0-9]" + ")", "gi")], // no separator: needs a digit
  ["ADDRESS", /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Ave|Avenue|St|Street|Rd|Road|Blvd|Lane|Ln|Dr|Drive|Way|Court|Ct)\b\.?(?:,\s*[A-Z][a-z]+(?:\s[A-Z][a-z]+)*)?(?:,\s*[A-Z]{2}\s+\d{5})?(?:,?\s+[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b)?/g], // + UK postcode
  ["DOB", new RegExp(LABEL("DOB|D\\.O\\.B|Date of Birth|Birth ?Date|Birthday|Born(?: on)?") +
    `(?:${MONTH}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+${MONTH}\\s+\\d{4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})` + ")", "gi")],
  // ---- developer secrets in their vendor formats: caught anywhere, no label needed ----
  ["SECRET", /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g],          // AWS access key ID
  ["SECRET", /\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}/g],          // GitHub
  ["SECRET", /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{16,}/g], // Stripe
  ["SECRET", /\bxox[abposr]-[A-Za-z0-9-]{10,}|https:\/\/hooks\.slack\.com\/services\/[\w/]+/g], // Slack
  ["SECRET", /\bAIza[0-9A-Za-z_-]{30,}/g],                                             // Google API key
  ["SECRET", /\bsk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g],                 // OpenAI, Anthropic
  ["SECRET", /\bglpat-[\w-]{20,}|\bnpm_[A-Za-z0-9]{30,}|\bhf_[A-Za-z0-9]{30,}|\bSG\.[\w-]{16,}\.[\w-]{16,}/g], // GitLab, npm, Hugging Face, SendGrid
  ["SECRET", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],          // JWT
  ["SECRET", /\b(?:Bearer|Basic|Token)[ \t]{1,3}(?<v>(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,})/g], // Authorization headers
  // private key blocks: the key material is hidden, the BEGIN/END lines stay so the text still reads as a key
  ["SECRET", /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[ \t]*\r?\n(?<v>[\s\S]+?)(?=\r?\n[ \t]*-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----)/g],
  // meeting links: the meeting ID, plus any passcode in the link (via secretAssignments)
  ["ID", /\bzoom\.us\/(?:j|my|w|s)\/(?<v>[\w.-]+)/gi],
  ["ID", /\bmeet\.google\.com\/(?<v>[a-z]{3}-[a-z]{4}-[a-z]{3})\b/g],
  ["ID", /\bteams\.microsoft\.com\/l\/meetup-join\/(?<v>[^\s"'<>)]+)/g],
  ["USER", /\blinkedin\.com\/in\/(?<v>[\w%.-]+)/gi],
];

// ---------- developer text: assignments, connection strings, hosts, paths ----------
// A value counts as a secret when the NAME says so: last part of AWS_SECRET_ACCESS_KEY, apiKey, "client_secret",
// db.password, ?pwd=. "key" alone (primary_key, sort_key) also needs a random-looking value.
const STRONG = new Set(["password", "passwd", "pwd", "pass", "passphrase", "passcode", "secret", "token", "credential",
  "credentials", "apikey", "pat", "pin", "otp"]);
const KEY_OWNER = new Set(["api", "secret", "access", "private", "signing", "encryption", "master", "license", "auth", "client",
  "app", "service", "account", "ssh", "session", "webhook", "admin", "root", "deploy", "write", "read"]);
const WEAK = new Set(["key", "auth", "sig", "signature", "salt", "cookie", "session", "sessionid", "sid"]);
const SUFFIX = new Set(["value", "base", "b64", "base64", "hex", "str", "raw", "plain", "text", "env"]);
const LITERAL = /^(?:true|false|none|null|nil|undefined|yes|no|on|off|required|optional|string|str|int|bool|boolean|any|object|redacted|hidden|secret|password|token|default|changeme|example|xxx+|\*+|\.+|-+)$/i;
// not a value: variables, template slots, expressions, file paths, our own placeholders
const REFERENCE = /^(?:\$|%[A-Za-z_]|\{\{|<[^>]*>$|\[[A-Z]+_\d+\]|[([{]|(?:~|\.{1,2})?\/[\w.\/-]*$|[A-Za-z]:\\|(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|settings|config|conf|env|ENV|secrets|vault|self|this|cfg|params|request|req|args|options|opts)\b|[A-Za-z_$][\w$.]*[([])/;
const nameParts_ = (n) => n.split(/[^A-Za-z0-9]+/).flatMap((p) => p.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) || []).map((p) => p.toLowerCase());
function secretName(name) {
  const parts = nameParts_(name);
  while (parts.length > 1 && SUFFIX.has(parts[parts.length - 1])) parts.pop();
  const last = parts[parts.length - 1], prev = parts[parts.length - 2];
  if (STRONG.has(last) || (last === "key" && KEY_OWNER.has(prev))) return "strong";
  if (WEAK.has(last)) return "weak";
  return null;
}
const looksRandom = (v) => (v.length >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v)) ||
  (v.length >= 24 && /^[A-Za-z0-9+/=_-]+$/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v));
const DOTTED_NAME = /^[A-Za-z_$][A-Za-z_$]*(?:\.[A-Za-z_$][\w$]*)+\.?$/; // settings.RESET_URL, a.b.c (no digits in the first part)
function realValue(v, quoted, strength) {
  if (v.length < 3 || LITERAL.test(v) || REFERENCE.test(v)) return false;
  if (!quoted && DOTTED_NAME.test(v) && !/\d/.test(v)) return false;
  if (!quoted && STOP.has(v.toLowerCase())) return false;             // "the token: was revoked"
  if (!quoted && /^[A-Za-z_]\w*$/.test(v) && !/\d/.test(v) && secretName(v)) return false; // password = DEFAULT_PASSWORD
  return strength === "strong" || looksRandom(v);
}
// KEY=value, key: value, "key": "value", key="value", ?key=value&
// Only the name and separator are matched; the value is read after the name passes, and a hidden value is
// skipped over. (A lookahead for the value re-scanned long runs like "a:a:a:..." and took seconds on 20 KB.)
const ASSIGN = /(?<![\w$.-])(["']?)([A-Za-z_][\w.-]*)\1[ \t]*(?::=|=>|[:=])[ \t]*/g;
const QUOTED = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/y;
const BARE = /[^\s"'`]+/y;
function secretAssignments(text) {
  const out = [];
  ASSIGN.lastIndex = 0;
  for (let m; (m = ASSIGN.exec(text)); ) {
    const strength = secretName(m[2]);
    if (!strength) continue;
    const at = ASSIGN.lastIndex;
    QUOTED.lastIndex = at;
    const q = QUOTED.exec(text);
    BARE.lastIndex = at;
    const b = q ? null : BARE.exec(text);
    if (!q && !b) continue;
    let v = q ? (q[1] ?? q[2] ?? q[3]) : b[0];
    if (!q) {
      if ("?&".includes(text[m.index - 1] || "")) v = v.split(/[&#]/)[0]; // URL query
      v = v.split(/[,;&](?=[\w.-]+=)/)[0];                                // pass=foo,fstype=ext4
      ASSIGN.lastIndex = at + v.length; // never re-read a value ("key=key=key=..." was quadratic)
      // code, not a value: "password = user", "{ password: user }", "login(user, password)"
      if (/^[A-Za-z_]+$/.test(v.replace(/[,;)\]}>]+$/, "")) && (/\s=\s*$/.test(m[0]) || /[,;)\]}]$/.test(v))) continue;
      v = v.replace(/[,;)\]}>]+$/, "");
      if (v.endsWith(":")) continue;                                       // "pass: default: ..." (a key, not a value)
    }
    v = v.trim();
    if (q) ASSIGN.lastIndex = at + q[0].length;
    if (realValue(v, !!q, strength)) out.push({ text: v, type: "SECRET" });
  }
  return out;
}
const GENERIC_USER = new Set(["admin", "administrator", "root", "user", "username", "users", "guest", "test", "postgres", "mysql",
  "redis", "mongo", "sa", "ubuntu", "ec2-user", "centos", "debian", "git", "www-data", "nobody", "deploy", "runner", "shared",
  "public", "default", "all users", "you", "your", "yourname", "your-name", "your_name", "name", "me", "xxx", "app", "service"]);
const realUser = (u) => u.length >= 2 && !GENERIC_USER.has(u.toLowerCase()) && !REFERENCE.test(u) && !LITERAL.test(u);
// Hostnames that are clearly private: a label such as "internal", "corp", "prod", or an internal suffix.
const INTERNAL_LABEL = /^(?:internal|intranet|intra|corp|local|lan|priv|private|prod|production|staging|stage|stg|dev|qa|uat|vpn|svc|cluster|consul)$/i;
const PUBLIC_TLD = /^(?:com|net|org|io|co|dev|app|ai|cloud|tech|biz|info|me|us|uk|de|jp|tw|cn|hk|sg|au|ca|fr|nl|ch|se|no|fi|dk|eu|in|kr|br|es|it|xyz|site|online|gov|edu|int|mil|ru|pl|be|at|ie|nz|il)$/i;
const HOST = /(?<![\w.@-])(?<![^/]\/)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}(?![\w-]|\.\w)/gi;
const IPV4 = /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w]|\.\d)/g;
const IPV6 = /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?)(?![\w:])/gi;
const PUBLIC_IP = new Set(["0.0.0.0", "8.8.8.8", "8.8.4.4", "1.1.1.1", "1.0.0.1", "9.9.9.9"]);
const PUBLIC_HOST = /^(?:localhost|host|hostname|server|remote|github\.com|gitlab\.com|bitbucket\.org|(?:[\w-]+\.)*example(?:\.(?:com|org|net))?|[\w.-]+\.(?:test|invalid|example))$/i;
// Documentation names (api.example.com, x.test) are public, unless an internal label says otherwise
// ("db.internal.acme-corp.example" in a sample is written to look like a private host).
function publicHost(h) {
  if (!PUBLIC_HOST.test(h)) return false;
  const labels = h.split("."), tld = labels.at(-1);
  return !(/^(?:example|test|invalid)$/i.test(tld) && labels.slice(0, -1).some((l) => INTERNAL_LABEL.test(l)));
}
function hostSpans(text) {
  const out = [];
  for (const m of text.matchAll(HOST)) {
    const labels = m[0].split("."), tld = labels.at(-1);
    // the marker must be a subdomain label (web.dev and protobuf.dev are public sites), or a private suffix
    const labelMarked = labels.slice(0, -1).some((l) => INTERNAL_LABEL.test(l));
    const marked = labelMarked || /^(?:internal|local|lan|corp|intranet|home)$/i.test(tld);
    const reserved = /^(?:example|test|invalid)$/i.test(tld);
    if (!marked || publicHost(m[0])) continue;
    const before = text.slice(Math.max(0, m.index - 2), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 2);
    const hostContext = before === "//" || before.endsWith("@") || /^:\d/.test(after);
    if (((PUBLIC_TLD.test(tld) || reserved) && labelMarked) || hostContext)
      out.push({ text: m[0], type: "HOST" });
  }
  for (const m of text.matchAll(IPV4))
    if (!/^(?:127|255)\./.test(m[0]) && !PUBLIC_IP.has(m[0])) out.push({ text: m[0], type: "HOST" });
  for (const m of text.matchAll(IPV6))
    if (m[0].replace(/[:0]/g, "").length >= 3 && /[a-f]|:.*:.*:/i.test(m[0])) out.push({ text: m[0], type: "HOST" });
  // scheme://user:password@host
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:/@'"`]+)(?::([^\s@/'"`]+))?@([^\s/:?#'"`,;]+)/gi)) {
    if (realUser(m[1])) out.push({ text: m[1], type: "USER" });
    if (m[2] && realValue(m[2], true, "strong")) out.push({ text: m[2], type: "SECRET" });
    if (!publicHost(m[3]) && !/^127\./.test(m[3])) out.push({ text: m[3], type: "HOST" });
  }
  // ssh deploy@prod-db, scp file james@10.0.0.4:/tmp
  for (const line of text.match(/\b(?:ssh|scp|sftp|rsync|mosh)\b[^\n]*/g) || [])
    for (const m of line.matchAll(/(?<![\w.-])([A-Za-z_][\w.-]*)@([A-Za-z0-9][\w.-]*[A-Za-z0-9])/g)) {
      if (realUser(m[1])) out.push({ text: m[1], type: "USER" });
      if (!publicHost(m[2]) && !/^127\./.test(m[2])) out.push({ text: m[2], type: "HOST" });
    }
  return out;
}
// /Users/<name>/, /home/<name>/, C:\Users\<name>\: the account name is usually the person's name.
const PATH_USER = /(?:\/(?:Users|home)\/|\b[A-Za-z]:\\{1,2}Users\\{1,2}|\\{1,2}Users\\{1,2})([^/\\\s"'`:*?<>|]+)/g;
function pathUsers(text) {
  return [...text.matchAll(PATH_USER)].map((m) => m[1]).filter(realUser).map((u) => ({ text: u, type: "USER" }));
}

export function ruleSpans(text) {
  const out = [];
  for (const [type, re, keep] of RULES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let t = (m.groups?.v ?? m[0]).trim();
      const labeled = m.groups?.v !== undefined;
      if (t && !occursIn(text, t)) {
        // mask() replaces whole words only: "$2.4 m" inside "$2.4 million" would have been skipped and leaked
        let a = m.index + m[0].lastIndexOf(t), b = a + t.length;
        while (a > 0 && /[A-Za-z0-9]/.test(text[a - 1]) && /[A-Za-z0-9]/.test(text[a])) a--;
        while (b < text.length && /[A-Za-z0-9]/.test(text[b]) && /[A-Za-z0-9]/.test(text[b - 1])) b++;
        t = text.slice(a, b);
      }
      if (t.length < 3 || (keep && !keep(t))) continue;
      if (type === "SECRET") {
        // "token = None", "SECRET=$FROM_VAULT", "the token: was revoked", 'PIN 4321",' in quoted prose
        const v = t.includes("\n") ? t : t.replace(/[.,;:"'”’)\]}]+$/, "").replace(/^["'“‘]+/, "");
        if (!realValue(v, false, "strong") || STOP.has(v.toLowerCase()) || (/^[A-Za-z_]\w*$/.test(v) && !/\d/.test(v) && secretName(v))) continue;
        if (/^[A-Za-z_]+$/.test(v) && /\s=\s/.test(m[0])) continue; // code: "self.password = user"
        out.push({ text: v, type, by: "rule", labeled });
        continue;
      }
      out.push({ text: t, type, by: "rule", labeled });
    }
  }
  for (const s of [...secretAssignments(text), ...hostSpans(text), ...pathUsers(text)])
    if (s.text.length >= 2) out.push({ ...s, by: "rule", labeled: true });
  // The same value found by a label ("Medical Record No. 0047815532") and by a bare shape (10 digits = phone):
  // the label knows better, so labeled spans come first and mask() keeps the first type per value.
  return out.sort((a, b) => b.labeled - a.labeled).map(({ labeled, ...s }) => s);
}

// A span only counts where it stands as whole words ("Al" must not match inside "Also").
// `titled`: only right after a title or greeting ("Ms. Carter", "Dear Hope"), for name parts that are also English words.
const TITLE_BEFORE = "(?<=(?<![A-Za-z])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Professor|Sir|Madam|Mister|Dear|Attn)\\.?[ \\t]{1,3})";
// inSentence: a list name that is also an everyday word ("Grace", "Will"): only after a word, a comma or a dash
// ("Dear Grace,", "Thanks, Grace", "Mr. Brown"), or alone on its line (a signature); never where a sentence starts
// ("Grace period ends…", "Will you reply?").
// Where an everyday word ("Grace", "Will", "Brown") reads as a name: after a lowercase word other than the/a/an/of
// ("ask Will", not "the Green Party", not the Title Case heading "How We Will Grow"), after a comma or semicolon
// ("Thanks, Grace"), after a title or a greeting ("Mr. Brown", "Hi Grace"). Whitespace runs are bounded: an
// unbounded look-back made 80,000 spaces take 4.5 s on every keystroke (round-4 audit F051).
const IN_SENTENCE_BEFORE = "(?:(?<=(?<![A-Za-z])[a-z]+[ \\t]{1,3})(?<!(?<![A-Za-z])(?:the|a|an|of)[ \\t]{1,3})|(?<=[,;][ \\t]{1,3})|" +
  "(?<=(?<![A-Za-z])(?:Hi|Hello|Hey|Thanks|Thank you|Cheers|Bye|Congrats|Congratulations|Welcome)[,!]?[ \\t]{1,3}))";
function spanRegex(t, titled = false, inSentence = false) {
  const pre = titled ? TITLE_BEFORE : /^[A-Za-z0-9]/.test(t) ? "(?<![A-Za-z0-9])" : "";
  const post = /[A-Za-z0-9]$/.test(t) ? "(?![A-Za-z0-9])" : "";
  if (inSentence) {
    const e = escapeRe(t);
    // ... or a line of its own (a signature: "Best,\nGrace") or a speaker label at a line start ("Grace: I'll send it")
    return new RegExp(`(?:(?:${IN_SENTENCE_BEFORE}|${TITLE_BEFORE})${e}${post}|` +
      `(?<=(?:^|\\n)[ \\t]{0,8})${e}(?:(?=[ \\t]{0,8}[,.!]?[ \\t]{0,8}(?:\\n|$))|(?=:[ \\t])))`, "g");
  }
  return new RegExp(pre + escapeRe(t) + post, "g");
}
export const occursIn = (text, t) => spanRegex(t).test(text);
const replaceSpan = (text, t, ph) => text.replace(spanRegex(t), () => ph);
const firstIndex = (text, t) => text.search(spanRegex(t));

// Text for the on-device model, in pieces of at most `max` characters. Paragraphs stay together when they fit.
// A longer paragraph is cut at a space (never inside a word) and each piece repeats the last ~200 characters
// of the previous one, so a name near a cut is seen whole at least once ("Daniel Oka" | "for" leaked before).
export function splitChunks(text, max) {
  max = Math.min(20000, Math.max(300, Math.floor(Number(max)) || 1800));
  if (text.length <= max) return [text];
  const out = [];
  let cur = "";
  for (const part of text.split(/(\n\s*\n)/)) {
    if ((cur + part).length > max && cur) { out.push(cur); cur = ""; }
    if (part.length > max) out.push(...longPieces(part, max));
    else cur += part;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
function longPieces(p, max) {
  const overlap = Math.min(200, Math.floor(max / 4));
  const out = [];
  let start = 0;
  for (;;) {
    let end = Math.min(p.length, start + max);
    if (end < p.length) {
      const space = p.slice(start + overlap * 2, end).search(/\s\S*$/); // last space in the piece
      if (space >= 0) end = start + overlap * 2 + space + 1;
    }
    out.push(p.slice(start, end));
    if (end >= p.length) return out;
    // the next piece starts about `overlap` characters back, at the start of a word
    let next = end - overlap;
    const sp = p.slice(next, end).search(/\s\S/);
    next = sp >= 0 ? next + sp + 1 : end;
    start = next > start ? next : end;
  }
}

// ---------- indirect clues ----------
// Names are hidden, but "the only pediatric cardiologist at [ORG_1]" can still tell a reader who it is. Gemini Nano
// lists such phrases on this computer (never the cloud: asking the cloud would send the very clues it finds).
export function parseClueList(raw) {
  const out = [];
  for (let line of String(raw || "").split("\n")) {
    line = line.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim();
    if (!line || /^(?:none|n\/a|no clues?)\.?$/i.test(line)) continue;
    const m = line.match(/^(?:clue|phrase|detail)\s*[:\-–]\s*(.+)$/i);
    const v = (m ? m[1] : line).trim().replace(/^["'“”‘’]+|["'“”‘’.,;:]+$/g, "");
    if (v && !/[<>]/.test(v)) out.push(v);
  }
  return out;
}
const CLUE_TAIL = /^(?:at|in|of|for|from|with|to|on|by|and|or|the|a|an|our|their|his|her|its|who|which|that|is|was)$/i;
const CLUE_HEAD = /^(?:at|in|of|for|from|with|to|on|by|and|or|who|which|that|is|was)$/i;
// The visible words of each clue as they stand in the hidden version, cut at placeholders and at edge words, so
// "Hide" hides exactly them: "the only pediatric cardiologist at [ORG_1]" -> "the only pediatric cardiologist".
// The clue check answered, but with neither clues found in the text nor NONE (a refusal, prose, the template
// echoed back): that is a failed check, not "none found".
export function unreadableClueAnswer(raw, masked) {
  const lines = answerLines(raw);
  if (!lines.length) return true;
  if (lines.every(noneLine)) return false;
  return !clueCandidates(masked, parseClueList(raw)).length;
}
export function clueCandidates(masked, clues) {
  const out = [];
  for (const c of clues) {
    for (const seg of String(c).split(/\[\s*[A-Za-z]+_\d+\s*\]/)) {
      const words = seg.trim().split(/\s+/).filter(Boolean);
      while (words.length && CLUE_TAIL.test(words.at(-1).replace(/[^A-Za-z]/g, ""))) words.pop();
      while (words.length && CLUE_HEAD.test(words[0].replace(/[^A-Za-z]/g, ""))) words.shift();
      const t = words.join(" ").replace(/^[\s,.;:]+|[\s,.;:]+$/g, "");
      if (t.split(/\s+/).length < 2 || t.length < 6 || out.includes(t) || !occursIn(masked, t)) continue;
      out.push(t);
    }
  }
  return out.slice(0, 12);
}

// Find t in text ignoring accents; returns the text as written there, or null.
const foldAccents = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function foldedFind(text, t) {
  const ft = foldAccents(t);
  let folded = "";
  const at = [];
  for (let i = 0; i < text.length; i++) for (const ch of foldAccents(text[i])) { folded += ch; at.push(i); }
  if (folded === text && ft === t) return null; // no accents on either side: nothing more to find
  const m = spanRegex(ft).exec(folded);
  if (!m) return null;
  const hit = text.slice(at[m.index], at[m.index + m[0].length - 1] + 1);
  return occursIn(text, hit) ? hit : null;
}

// Keep only model spans that really occur in the text (models sometimes invent or paraphrase).
export function groundSpans(text, spans, by = "model") {
  const ok = [], invented = [];
  for (const s of spans || []) {
    const t = String(s?.text || "").trim().replace(/^["'“”‘’]+|["'“”‘’.,;:]+$/g, "");
    if (t.length < 2) continue;
    const type = TYPES.includes(s?.type) ? s.type : guessType(t);
    if (occursIn(text, t)) { ok.push({ text: t, type, by }); continue; }
    // the model wrote the name without its accents ("Daniel Okafor" for "Dańiel Okafoŕ"): hide it as written
    const asWritten = foldedFind(text, t);
    (asWritten ? ok : invented).push({ text: asWritten || t, type, by });
  }
  // "Hope" listed next to "Hope Davis": a first name that is also an English word would hide "Hope you are
  // well"; the full name already covers the person.
  const words = (x) => x.text.split(/[\s,]+/);
  return { ok: ok.filter((x) => !(NAME_WORDS.has(x.text.toLowerCase()) && ok.some((o) => o !== x && words(o).includes(x.text)))), invented };
}

// The fast on-device prompt answers with plain lines ("PERSON: Kevin Liu"); JSON-constrained
// output was 6x slower on a real Mac (1.9 s vs 10-12 s per text) with no accuracy gain.
const ORG_HINT = /(?:\b(?:Inc|LLC|Ltd|Corp|Corporation|Co|Company|Clinic|Hospital|Bank|Group|Partners|Logistics|University|College|School|Foundation|Agency|Associates|Holdings|Labs?|Studio|Systems|Technologies|Capital|Fund|Trust|Law|Legal|Insurance|Health|Medical|Center|Centre)\b|&)/;
export function guessType(t) {
  if (/^\d/.test(t)) return "ADDRESS";
  return ORG_HINT.test(t) ? "ORG" : "PERSON";
}
const KIND = { PERSON: "PERSON", NAME: "PERSON", ORG: "ORG", ORGANIZATION: "ORG", COMPANY: "ORG", ADDRESS: "ADDRESS" };
const KIND_RE = "(PERSON|NAME|ORG|ORGANIZATION|COMPANY|ADDRESS)";
// Accepts the formats Gemini Nano actually produces: "ORG: Acme", "TYPE: ORG, Acme" (seen on a real Mac),
// "Acme (ORG)", bullets/numbers, and several items joined with "|" or ";" on one line.
export function parseNameList(raw) {
  return parseNameLines(raw).map(({ text, type }) => ({ text, type }));
}
// JSON answers ({"PERSON": [...]}, [{"type": "PERSON", "name": ...}]), sometimes inside a ```json block.
const kindOf = (k) => { const u = String(k || "").toUpperCase(); return KIND[u] || KIND[u.replace(/S$/, "")] || KIND[u.replace(/ES$/, "")] || (u === "PEOPLE" ? "PERSON" : null); };
function jsonNames(raw) {
  const s = String(raw || ""), a = s.search(/[[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a < 0 || b <= a) return null;
  let v;
  try { v = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  const out = [];
  const walk = (x, kind) => {
    if (typeof x === "string") { if (x.trim()) out.push({ text: x.trim(), type: kind || guessType(x.trim()), labeled: !!kind }); return; }
    if (Array.isArray(x)) { for (const y of x) walk(y, kind); return; }
    if (!x || typeof x !== "object") return;
    const k = kindOf(x.type ?? x.kind ?? x.category ?? x.label);
    const val = x.name ?? x.value ?? x.text ?? x.entity;
    if (k && typeof val === "string") { if (val.trim()) out.push({ text: val.trim(), type: k, labeled: true }); return; }
    for (const [key, y] of Object.entries(x)) walk(y, kindOf(key) || kind);
  };
  walk(v, null);
  return out.length ? out : null;
}
// Each item also says whether the model labeled it ("PERSON: ...").
const GREETING = /^(?:hi|hello|hey|hiya|dear|greetings|thanks|thank you|cheers|regards|best regards|kind regards|sincerely),?\s+(?=\S)/i;
function parseNameLines(raw) {
  const json = jsonNames(raw);
  if (json) return json;
  const out = [];
  for (let line of String(raw || "").split("\n")) {
    line = line.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^type\s*[:\-–]\s*/i, "").trim();
    if (!line || /^(none|n\/a|no (?:names|entities))\.?$/i.test(line)) continue;
    let kind = null, value = line;
    let m = line.match(new RegExp(`^${KIND_RE}\\s*[:\\-–,]\\s*(.+)$`, "i"));
    if (m) { kind = KIND[m[1].toUpperCase()]; value = m[2]; }
    else if ((m = line.match(new RegExp(`^(.+?)\\s*\\(${KIND_RE}\\)$`, "i")))) { kind = KIND[m[2].toUpperCase()]; value = m[1]; }
    for (let v of value.split(/\s*[|;]\s*/)) {
      v = v.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
      if (!v || /[<>]/.test(v)) continue; // "<name>" echoed from the prompt
      // "Hi Daniel" (Mac recording 11-25): the greeting is not part of the name, or every answer that greets
      // [PERSON_1] would come back as "Hi Hi Daniel"
      if (kind === "PERSON" || (!kind && guessType(v) === "PERSON")) v = v.replace(GREETING, "").replace(/[,;:]+$/, "");
      if (!v) continue;
      out.push({ text: v, type: kind || guessType(v), labeled: !!kind });
    }
  }
  return out;
}
// The model answered, but with neither a list nor "none" (a refusal, a chat reply, another format): that is not
// "no names in this text", so the check must count as failed instead of passing everything through.
export function unreadableNameAnswer(raw, text) {
  if (!String(raw || "").trim()) return true; // no answer at all: the prompt asks for NONE when there are none
  if (answerLines(raw).every(noneLine)) return false;
  const items = parseNameLines(raw);
  if (!items.length) return true; // only the prompt's own template echoed back ("PERSON: <name>")
  if (items.some((x) => x.labeled)) return false;
  return !groundSpans(text, items).ok.length;
}
// "NONE" in any wording a small model uses: "None found.", "No names found.", "There are no names in this text.", "N/A".
// Every word of the line must come from this short list. Matching only the first word let a refusal ("No, I can't
// help with that.") or an answer that goes on ("No company names, but there is grace liu") count as "no names".
const NONE_WORDS = new Set((
  "none n/a nothing no not nor there are is were was the this a any of in to here or and other text " + // not "an", "na": names
  "name names person persons people personal company companies organization organizations organisation organisations " +
  "address addresses street item items entity entities match matches result results private sensitive topic topics " +
  "clue clues detail details phrase phrases identifying identifiable specific relevant such that could still identify " +
  "someone anyone found detected present mentioned identified listed list given provided contains contain does has have applicable"
).split(" "));
const NONE_START = new Set(["none", "n/a", "nothing", "no", "there", "the", "this"]);
const NONE_SAYS_NO = new Set(["none", "n/a", "nothing", "no", "not", "nor"]);
function noneLine(l) {
  const w = l.toLowerCase().replace(/[.,;:!?()"“”]/g, " ").split(/\s+/).filter(Boolean);
  // ... and must say no: "The name is An" is made of list words too, but names someone (round-4 audit F049)
  // a bare "No." could be a refusal as well as "no names": only "None"/"Nothing"/"N/A" stand alone (round-5 audit)
  if (w.length === 1 && w[0] === "no") return false;
  return w.length > 0 && w.length <= 16 && NONE_START.has(w[0]) && w.every((x) => NONE_WORDS.has(x)) && w.some((x) => NONE_SAYS_NO.has(x));
}
const answerLines = (raw) => String(raw || "").split("\n")
  .map((l) => l.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean);

// Text from anywhere (typed, pasted, right-clicked, read from a file) is cleaned before any check: invisible
// characters inside a word (soft hyphen, zero-width space/joiner, word joiner, BOM) would let "Dan\u00ADiel" slip
// past every check; accents are composed (NFC); full-width Latin letters and digits become plain ones.
// Punctuation, including full-width CJK punctuation, is left as written.
const INVISIBLE = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;
export function cleanInput(s) {
  return String(s ?? "").replace(INVISIBLE, "").normalize("NFC")
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF20\uFF0B\uFF03\uFF3F]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    // \uFF0E \uFF0D and the full-width space are also CJK punctuation and indents: only between plain letters/digits
    // (grace\uFF20example\uFF0Ecom, 0912\uFF0D345\uFF0D678, 4111\u30001111), where they are part of an email, a number or an ID
    .replace(/(?<=[0-9A-Za-z])[\uFF0E\uFF0D\u3000](?=[0-9A-Za-z+])/g, (c) => (c === "\u3000" ? " " : String.fromCharCode(c.charCodeAt(0) - 0xFEE0)))
    // "password：hunter2", "PIN：4821" (a Chinese input method types the full-width colon), "（02）2345-6789"
    .replace(/(?<=[0-9A-Za-z])\uFF1A(?=[ \t]*[0-9A-Za-z])/g, ":")
    .replace(/\uFF08([0-9A-Za-z+ -]{1,12})\uFF09/g, "($1)");
}

// The on-device model sometimes returns a near-miss of a name that IS in the text
// (seen on a real Mac: "Marvin Liu" returned for "Kevin Liu", so Kevin Liu leaked).
// Leaking is worse than over-masking, so map each invented PERSON/ORG span to the
// capitalized phrase(s) in the text that share one of its distinctive words.
const NOT_NAME = new Set(["The", "A", "An", "Dr", "Mr", "Mrs", "Ms", "Mx", "Prof", "Hi", "Hello", "Dear", "Please",
  "Patient", "Customer", "Client", "Our", "Her", "His", "Their", "My", "Your", "Best", "Regards", "Thanks", "Inc", "LLC", "Ltd", "Co"]);
// Latin letters with accents count as letters ("José García", "Zoë Müller", "Søren"): A–Z alone missed them.
const LATIN = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F";
const CAP = `[A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE\\u0100-\\u024F][${LATIN}'’-]+`;
const WL = `(?<![${LATIN}])`, WR = `(?![${LATIN}])`; // word edges that know accented letters
// Capitalized words that are common in business text and say nothing about who or which company.
const COMMON_WORDS = new Set(("Division Department Dept Resources Human Team Group Office Center Centre Unit Section Ext Extension " +
  "Project Program Programme Manager Director Officer Assistant Senior Junior Lead Head Chief Vice President Committee Board " +
  "Meeting Report Policy Order Purchase Invoice Contract Agreement Request Review Quarter Annual Monthly Weekly Daily Summary " +
  "Update Notice Subject Re Fwd Sincerely Staff Employee Supplier Vendor Service Services Support Sales Marketing Finance " +
  "Accounting Legal Operations Engineering Production Quality Logistics Procurement Payroll Benefits Training Safety Security " +
  "Customer Client Patient Building Floor Room Suite Street Road Avenue North South East West New Inc Ltd LLC Corp Co Company " +
  "Corporation Account Number Insurance Member Date Time Phone Email Address Name National Medical Record Corporate Travel " +
  "Card System Access Confidential Registered Birth Mobile Salary Adjustment Sick Leave Approval Bank Branch Holder Username " +
  "Temporary Password Disclosure Compensation Notice Reminder Expiry Bonus Payroll Director Assistant Regards Dear " +
  // field labels from the rule pack ("Passport No.", "Driver's License", "Sort Code"): labels, not names
  "Passport No Driver's Driver’s Drivers Driving License Licence Social Tax Identification Routing Sort Code Swift Wire Transfer " +
  "Payment Payments Applicant Visa Residence Permit Error Traceback File Line Key Token Secret Private Public Bearer Authorization").split(" "));
const COMMON_CAPS = new Set(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "MRI", "CEO", "CFO", "CTO", "HR", "Senior Analyst", "Performance", "Insurance", "Thank", "Thanks"]);

export function repairNearMisses(text, invented) {
  const out = [];
  for (const s of invented) {
    if (!["PERSON", "ORG"].includes(s.type)) continue;
    // Only repair things shaped like a name: 1-5 capitalized words, no digits, @, | or commas.
    if (!/^[A-Z][A-Za-z'’.&-]*(?:\s+[A-Z&][A-Za-z'’.&-]*){0,4}$/.test(s.text)) continue;
    const words = (s.text.match(new RegExp(`${WL}${CAP}${WR}`, "g")) || [])
      .filter((w) => !NOT_NAME.has(w) && !COMMON_WORDS.has(w) && w.length >= 3);
    for (const w of words) {
      const re = new RegExp(`(?:${WL}(${CAP})\\s+)?${WL}${escapeRe(w)}${WR}(?:\\s+(${CAP}))?`, "g");
      for (const m of text.matchAll(re)) {
        let phrase = m[0];
        if (m[1] && NOT_NAME.has(m[1])) phrase = phrase.slice(m[1].length).trimStart();
        if (m[2] && NOT_NAME.has(m[2])) phrase = phrase.slice(0, phrase.length - m[2].length).trimEnd();
        if (phrase.trim().length >= 3) out.push({ text: phrase.trim(), type: s.type, by: "repair" });
      }
    }
  }
  return out;
}


// A found full name also hides its parts where they appear alone: "Yi-Wen Chen" -> "Dear Yi-Wen," (seen leak on
// a real Mac). Parts shorter than 3 letters, titles and common words are skipped.
// English words that are also first names or surnames: never hidden on their own as a PART of a name
// ("Hope" from "Hope Davis" hid "Hope you are well" on a real Mac). The full name is still hidden.
const NAME_WORDS = new Set(("will may mark grace bill rose june april august art hope faith joy young long king price little brown " +
  "white green black gray grey page hall wood ward rich summer winter autumn dawn victor gene don sue pat ray rob bob ben drew dean " +
  "ivy holly iris lily daisy olive ruby amber pearl crystal penny honey sunny star sky river stone storm rain ocean chase hunter " +
  "baker carter cook mason miller parker porter fisher taylor turner walker bishop knight major frank earnest sterling noble royal " +
  "guy jack jean max lane love field banks bush moss rice bell case cash reed sage wade glen hardy kay mercy trust honor justice " +
  "liberty unity destiny charity patience prudence constance felicity harmony melody trinity haven precious").split(" "));
export function nameParts(text, spans) {
  const persons = spans.filter((s) => s.type === "PERSON");
  const partsOf = (name) => [...new Set(name.split(/[\s,]+/).map((w) => w.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "")))]
    .filter((t) => t.length >= 3 && /^[A-Z]/.test(t) && t !== name && !NOT_NAME.has(t) && !COMMON_WORDS.has(t) && !COMMON_CAPS.has(t));
  // A part that belongs to one person gets that person's placeholder ("Dr. Moreno" = "Rafael Moreno");
  // a part shared by two people ("Carter" of Helen and Tom Carter) gets its own, because it could be either.
  const owners = new Map();
  for (const s of persons) for (const t of partsOf(s.text)) owners.set(t, new Set([...(owners.get(t) || []), s.text]));
  const out = [];
  for (const s of persons) {
    for (const t of partsOf(s.text)) {
      if (out.some((o) => o.text === t)) continue;
      // An English word that is also a name ("Carter", "Hope") is hidden only right after a title or greeting
      // ("Dear Ms. Carter", "Dear Hope,"), so "Hope you are well" stays readable (seen on a real Mac).
      const titled = NAME_WORDS.has(t.toLowerCase());
      if (!spanRegex(t, titled).test(text)) continue;
      const one = owners.get(t).size === 1;
      out.push({ text: t, type: "PERSON", by: s.by || "model", ...(titled ? { titled: true } : {}), ...(one ? { sameAs: s.text } : {}) });
    }
  }
  return out;
}

// User-defined rules: each group maps several words to one replacement word chosen by the user.
// Matching is case-insensitive and whole-word; the cloud sees the replacement word itself.
const PH_SHAPE = /\[\s*[A-Za-z]+_\d+\s*\]/;
export function validGroups(groups) {
  return (groups || [])
    .map((g) => ({
      replace: String(g?.replace || "").trim(),
      words: [...new Set((g?.words || []).map((w) => String(w).trim()).filter((w) => w.length >= 2))],
      restore: g?.restore !== false,
    }))
    .filter((g) => g.replace && !PH_SHAPE.test(g.replace) && g.words.length && !g.words.some((w) => w.toLowerCase() === g.replace.toLowerCase()));
}
export function customSpans(text, groups) {
  const out = [], claimed = [];
  const all = validGroups(groups).flatMap((g) => g.words.map((w) => [w, g]));
  // longer words first, so "Acme Corp" claims its place before "Acme" can match inside it
  for (const [w, g] of all.sort((a, b) => b[0].length - a[0].length)) {
    const pre = /^[A-Za-z0-9]/.test(w) ? "(?<![A-Za-z0-9])" : "";
    const post = /[A-Za-z0-9]$/.test(w) ? "(?![A-Za-z0-9])" : "";
    for (const m of text.matchAll(new RegExp(pre + escapeRe(w) + post, "gi"))) {
      const a = m.index, b = a + m[0].length;
      if (claimed.some(([x, y]) => a < y && x < b)) continue;
      claimed.push([a, b]);
      if (!out.some((o) => o.text === m[0] && o.label === g.replace)) out.push({ text: m[0], type: "CUSTOM", label: g.replace, restore: g.restore, by: "custom" });
    }
  }
  return out.sort((p, q) => text.indexOf(p.text) - text.indexOf(q.text));
}

// Mask by marking non-overlapping intervals on the ORIGINAL text, then rebuilding it once.
//  - user rules (spans with a label) claim their positions first, then longer spans before shorter ones;
//  - a short span still covers its own separate occurrences ("Liu" in "Mr. Liu" after "Kevin Liu");
//  - nothing is ever replaced inside an inserted placeholder.
// Same value -> same placeholder; [TYPE_n] numbered in reading order; user rules use their own word.
// `prior`: the `assign` of an earlier mask() in the same conversation. Values keep the placeholder they had, and new
// values get the next free number, so "[PERSON_2]" means the same person in every message (it once moved to another).
const foldKey = (k) => k.toLowerCase().replace(/\s+/g, " ");
const FOLD_TYPES = new Set(["PERSON", "ORG", "ADDRESS", "EMAIL"]);
export function mask(text, spans, prior = null) {
  // One name part, two people ("Grace" when the text names Grace Liu and Grace Chen, from two lists, or a list and
  // Gemini Nano): putting back either full name could name the wrong person, so the part gets its own placeholder
  // and comes back as itself (round-4 audit F046).
  const ownerOf = (s) => (s?.sameAs || (s?.restoreTo && s.restoreTo !== s.text ? s.restoreTo : "")).toLowerCase();
  const owners = new Map();
  for (const s of spans) if (s?.text && ownerOf(s)) owners.set(s.text, new Set([...(owners.get(s.text) || []), ownerOf(s)]));
  // every full name in the text counts, also one whose own "Grace" was not hidden (Gemini Nano's Grace Kim)
  const wholeNames = [...new Set(spans.filter((s) => s?.text && !ownerOf(s) && /\s/.test(s.text.trim())).map((s) => (s.restoreTo || s.text).toLowerCase()))];
  for (const [part, set] of owners) for (const n of wholeNames) if (n.split(/[\s,]+/).includes(part.toLowerCase())) set.add(n);
  spans = spans.map((s) => (s?.text && ownerOf(s) && owners.get(s.text).size > 1
    ? { text: s.text, type: s.kind || (s.type === "CUSTOM" ? "PERSON" : s.type), by: s.by, ...(s.titled ? { titled: true } : {}), ...(s.inSentence ? { inSentence: true } : {}) }
    : s));
  const uniq = [];
  for (const s of spans) if (s?.text && !uniq.some((u) => u.text === s.text && u.label === s.label && !u.titled === !s.titled && !u.inSentence === !s.inSentence)) uniq.push(s);
  const order = [...uniq].sort((a, b) => (b.label ? 1 : 0) - (a.label ? 1 : 0) || b.text.length - a.text.length);
  const taken = []; // [start, end, span]
  for (const s of order) {
    for (const m of text.matchAll(spanRegex(s.text, s.titled, s.inSentence))) {
      const a = m.index, b = m.index + m[0].length;
      if (!taken.some(([x, y]) => a < y && x < b)) taken.push([a, b, s]);
    }
  }
  taken.sort((p, q) => p[0] - q[0]);
  const pieces = [];           // [start, end, placeholder] over the ORIGINAL text, for row-aligned display
  const map = new Map();       // placeholder -> original
  const noRestore = new Set(); // user words whose real value must not be put back
  const phOfValue = new Map(prior || []);
  const counters = {};
  for (const ph of phOfValue.values()) {
    const m = /^\[([A-Z]+)_(\d+)\]$/.exec(ph);
    if (m) counters[m[1]] = Math.max(counters[m[1]] || 0, Number(m[2]));
  }
  // Placeholders the text already contains ("Dear [PERSON_1]," in a template) are never given to a real value,
  // so the cloud cannot confuse them and they are never "restored" to someone.
  const literal = new Set([...text.matchAll(PH_RE)].map(phKey));
  // `sameAs`: the user said this text is the same thing as an already hidden value ("Kev" = "Kevin Liu"),
  // so it gets that value's placeholder, and restoring gives the full value.
  const targetOf = (s) => (s.sameAs ? uniq.find((u) => u.text === s.sameAs && !u.sameAs && !u.titled) : null);
  let masked = "", last = 0;
  for (const [a, b, s0] of taken) {
    const s = targetOf(s0) || s0;
    const key = (s.label ? "L:" + s.label : "T:" + s.type) + "\u0000" + s.text;
    let ph = phOfValue.get(key);
    // the same value in another case ("sarah lin", "SARAH LIN" after "Sarah Lin") is the same person: same placeholder
    // (Mac recording 11-25: a reply typed in lowercase got a new one)
    // only for names and addresses: two passwords, keys or IDs that differ by case are two values (round-5 audit)
    if (!ph && !s.label && FOLD_TYPES.has(s.type)) {
      const fk = foldKey(key);
      for (const [k, v] of phOfValue) if (foldKey(k) === fk) { ph = v; phOfValue.set(key, v); break; }
    }
    if (!ph) {
      if (s.label) ph = s.label;
      else {
        let n = counters[s.type] || 0;
        do n++; while (literal.has(`[${s.type}_${n}]`));
        counters[s.type] = n;
        ph = `[${s.type}_${n}]`;
      }
      phOfValue.set(key, ph);
    }
    if (!map.has(ph)) {
      map.set(ph, s.restoreTo || s.text); // a user word restores to the first variant that appears
      if (s.label && s.restore === false) noRestore.add(ph);
    }
    masked += text.slice(last, a) + ph;
    pieces.push([a, b, ph]);
    last = b;
  }
  masked += text.slice(last);
  return { masked, map, noRestore, pieces, assign: phOfValue };
}

// A found name also hides its other casings: "DANIEL OKAFOR" and "daniel okafor" for "Daniel Okafor" (several
// words: any casing); one word only in CAPITALS ("KOVAC"), so a name like "May" never hides "may we start".
export function caseVariants(text, spans) {
  const out = [];
  for (const s of spans) {
    if (!["PERSON", "ORG", "ADDRESS"].includes(s.type) || s.sameAs || s.titled || s.text.length < 3) continue;
    const several = /\s/.test(s.text.trim());
    const pre = /^[\p{L}\p{N}]/u.test(s.text) ? "(?<![\\p{L}\\p{N}])" : "";
    const post = /[\p{L}\p{N}]$/u.test(s.text) ? "(?![\\p{L}\\p{N}])" : "";
    const re = several ? new RegExp(pre + escapeRe(s.text) + post, "giu") : new RegExp(pre + escapeRe(s.text.toUpperCase()) + post, "gu");
    for (const m of text.matchAll(re))
      if (m[0] !== s.text && !out.some((o) => o.text === m[0]) && !spans.some((o) => o.text === m[0]))
        out.push({ text: m[0], type: s.type, by: s.by || "model", sameAs: s.text });
  }
  return out;
}

// Placeholders of passwords, keys, account/card numbers, IDs and birth dates that an answer puts back. A text
// from someone else can ask the cloud to list them, so the restored draft would carry them to that person.
const SENSITIVE_RESTORE = new Set(["SECRET", "ACCOUNT", "ID", "DOB"]);
export function sensitiveRestored(raw, map) {
  const out = [];
  for (const m of String(raw).matchAll(PH_RE)) {
    const ph = phKey(m);
    if (SENSITIVE_RESTORE.has(ph.slice(1, ph.lastIndexOf("_"))) && map.has(ph) && !out.includes(ph)) out.push(ph);
  }
  return out;
}

// Restore on this device. Tolerates the cloud model writing "[person_1]", "PERSON_1" or "[ PERSON_1 ]".
// Spaces are only swallowed INSIDE brackets, never around a bare PERSON_1.
const PH_RE = new RegExp(`\\[\\s*(${TYPES.join("|")})_(\\d+)\\s*\\]|\\b(${TYPES.join("|")})_(\\d+)\\b`, "gi");
const phKey = (m) => `[${(m[1] || m[3]).toUpperCase()}_${m[2] || m[4]}]`;
const isTypePh = (k) => /^\[[A-Z]+_\d+\]$/.test(k);
export function unmask(text, map, noRestore = new Set()) {
  let out = String(text).replace(PH_RE, (...m) => map.get(phKey(m)) ?? m[0]);
  for (const [label, original] of map) {
    if (isTypePh(label) || noRestore.has(label)) continue;
    out = out.replace(spanRegex(label), () => original);
  }
  return out;
}
export function droppedPlaceholders(reply, map) {
  const seen = new Set([...String(reply).matchAll(PH_RE)].map(phKey));
  return [...map.keys()].filter((ph) => (isTypePh(ph) ? !seen.has(ph) : !occursIn(String(reply), ph)));
}

// Capitalized word pairs still visible after masking: shown to the user as "maybe a name?".
// Every adjacent pair is checked, so "Patient Grace Liu" still yields "Grace Liu".
// Languages, scripts and nationalities: "Translate it into Traditional Chinese" names nobody (Mac recording 11-25).
const LANGUAGE_WORDS = new Set(("Chinese Mandarin Cantonese Taiwanese English Japanese Korean French German Spanish Portuguese Italian Dutch " +
  "Russian Arabic Hindi Thai Vietnamese Indonesian Malay Turkish Polish Swedish Norwegian Danish Finnish Greek Hebrew Czech " +
  "Hungarian Romanian Ukrainian Tagalog Filipino Persian Farsi Urdu Bengali Tamil Swahili Latin American British Canadian " +
  "Australian Brazilian Mexican European Asian African Traditional Simplified").split(" "));
export function suggestions(masked) {
  const out = new Set();
  const words = [...masked.matchAll(new RegExp(`${WL}${CAP}${WR}`, "g"))];
  // ALL-CAPS words are headings ("ADDRESSEE ONLY"), not names
  const nameLike = (w) => !NOT_NAME.has(w) && !COMMON_CAPS.has(w) && !COMMON_WORDS.has(w) && !/^[A-Z][A-Z'’-]+$/.test(w);
  for (let k = 0; k + 1 < words.length; k++) {
    const a = words[k], b = words[k + 1];
    const gap = masked.slice(a.index + a[0].length, b.index);
    if (!/^[ \t]+$/.test(gap)) continue; // must be separated by spaces only
    // "Traditional Chinese" is a language, "Daniel French" a person: skip only when both words are language words
    if (LANGUAGE_WORDS.has(a[0]) && LANGUAGE_WORDS.has(b[0])) continue;
    if (nameLike(a[0]) && nameLike(b[0]) && !COMMON_CAPS.has(`${a[0]} ${b[0]}`)) out.add(`${a[0]} ${b[0]}`);
  }
  return [...out];
}

// What is still visible after masking (for the "did anything leak?" check).
export function leaks(masked, expected) {
  return expected.filter((e) => masked.includes(e));
}

// Scoring helper for the lab: an expected value counts as caught if a found span overlaps it.
export function score(expected, found) {
  const caught = expected.filter((e) => found.some((f) => f.text.includes(e) || (e.includes(f.text) && f.text.length >= 3)));
  const missed = expected.filter((e) => !caught.includes(e));
  const extra = found.filter((f) => !expected.some((e) => f.text.includes(e) || e.includes(f.text)));
  return { caught, missed, extra };
}

// Cloak's on-device name check is English-only. Any run of letters from a non-Latin script that is still
// VISIBLE (not covered by a placeholder or a user rule) cannot have been checked for names.
// Greek is allowed so units like "5 μg" do not trigger it.
const FOREIGN_RUN = /(?:(?![\p{Script=Latin}\p{Script=Greek}])\p{L})+/gu;
export function unsupportedRuns(visibleText) {
  return [...new Set(String(visibleText).match(FOREIGN_RUN) || [])];
}

// Type for text the user hides by hand: names keep a name type; anything else is neutral [HIDDEN_n].
export function userType(t) {
  if (/\d/.test(t)) return "ID";
  if (/^[A-Z]/.test(t)) return guessType(t);
  return "HIDDEN";
}

// ---------- row-aligned (diff-style) display ----------
// Rows break at newlines and at sentence ends, never inside a hidden value, so the original and the cloud
// version can be shown side by side one sentence per row: long texts never drift out of alignment.
const ABBR = new Set(("Dr Mr Mrs Ms Mx Prof St Ave Rd Blvd Inc Ltd Co Corp Jr Sr No vs etc Ext Dept Fig Jan Feb Mar Apr " +
  "Jun Jul Aug Sep Sept Oct Nov Dec Mon Tue Wed Thu Fri Sat Sun approx est Approx Ref Exp exp Sec Dist Fl Bldg Tel Ph Attn Encl").split(" "));
export function rowRanges(text, pieces = []) {
  const inside = (i) => pieces.some(([a, b]) => i > a && i < b);
  const rows = [];
  let start = 0;
  const push = (end, para) => { rows.push({ start, end, para }); };
  let para = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      if (inside(i)) continue; // a multi-line hidden value (private key) stays on one row
      push(i, para); start = i + 1; para = true; continue;
    }
    if (!".?!".includes(ch) || inside(i)) continue;
    let j = i + 1;
    while (j < text.length && `"'”’)]`.includes(text[j])) j++;
    let k = j;
    while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
    if (k === j || k >= text.length || !/[A-Z0-9"“'‘(\[]/.test(text[k]) || inside(k)) continue;
    if (ch === ".") {
      const word = (text.slice(start, i).match(/([A-Za-z]+)$/) || [])[1] || "";
      if (ABBR.has(word) || word.length === 1) continue; // "Dr. Ortiz", "J. Smith"
      // list numbers at the start of a line: "1. Salary", "**2. Sick Leave**"
      const lineStart = text.lastIndexOf("\n", i) + 1;
      if (/^[\s*_#>-]*\d{1,3}$/.test(text.slice(lineStart, i))) continue;
    }
    push(k, para); // trailing spaces stay with the sentence, so rows concatenate back to the text
    start = k; para = false; i = k - 1;
  }
  push(text.length, para);
  return rows;
}
// Each row: the original slice and the same slice as the cloud sees it.
export function alignedRows(text, pieces = []) {
  const rel = pieces.filter(([a]) => a < text.length);
  return rowRanges(text, rel).map(({ start, end, para }) => {
    let masked = "", pos = start;
    const segs = []; // original text in pieces: { t, ph } where ph is set for parts the cloud won't see
    for (const [a, b, ph] of rel) {
      if (b <= start || a >= end) continue;
      if (a > pos) segs.push({ t: text.slice(pos, a), ph: null });
      segs.push({ t: text.slice(a, b), ph });
      masked += text.slice(pos, a) + ph;
      pos = b;
    }
    if (end > pos) segs.push({ t: text.slice(pos, end), ph: null });
    masked += text.slice(pos, end);
    return { orig: text.slice(start, end), masked, para, segs, start, end };
  });
}

// A model span made only of common words ("Company", "HR Division") hides nothing private and reads badly.
// Everyday nouns a model lists as if they were names ("the client", "my manager").
const GENERIC_NOUNS = new Set(("client clients customer customers company companies firm team teams group staff employee employees " +
  "colleague colleagues partner partners vendor vendors supplier suppliers manager managers boss director doctor doctors nurse " +
  "patient patients user users person people friend friends family husband wife son daughter mother father mom dad parent " +
  "parents everyone someone anyone office department bank hospital clinic school university store shop agency board " +
  "management sales support legal finance hr it marketing").split(" "));
export function isGeneric(t, type = null) {
  const words = String(t).split(/[\s,]+/).filter(Boolean);
  // a person's name typed in lowercase ("tomasz wierzbicki", "priya") is still a name (Mac test 11-24), unless one of
  // its words is an everyday one ("my manager", "the client")
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const everyday = (w) => STOP.has(w) || GENERIC_NOUNS.has(w) || NOT_NAME.has(cap(w)) || COMMON_WORDS.has(cap(w)) || COMMON_CAPS.has(cap(w));
  if (type === "PERSON" && words.length && words.every((w) => /^[a-z]/.test(w)) && !words.some(everyday)) return false;
  return words.length > 0 && words.every((w) => NOT_NAME.has(w) || COMMON_WORDS.has(w) || COMMON_CAPS.has(w) || /^[a-z]/.test(w));
}

// ---------- what changed between the original and the answer (word level, like track changes) ----------
const STOP = new Set(("the a an and or but of to in on at for with by from as into onto upon about over under your you yours we our us " +
  "it its is are was were be been being will would can could shall should may might must this that these those there here " +
  "please thank thanks if any all each also not no so than then very just more most such have has had do does did").split(" "));
const normWord = (t) => t.replace(/^[*_"'“”‘’(\[]+|[*_"'“”‘’)\].,;:!?]+$/g, "").toLowerCase();
// Returns token lists for both texts with `changed` flags, plus the share of words kept.
// Returns null for very long texts (the comparison is quadratic).
export function wordDiff(a, b, maxWords = 1500) {
  const ta = String(a).match(/\S+|\s+/g) || [], tb = String(b).match(/\S+|\s+/g) || [];
  const wa = [], wb = [];
  ta.forEach((t, i) => { if (/\S/.test(t)) wa.push(i); });
  tb.forEach((t, i) => { if (/\S/.test(t)) wb.push(i); });
  const n = wa.length, m = wb.length;
  if (n > maxWords || m > maxWords) return null;
  const na = wa.map((i) => normWord(ta[i])), nb = wb.map((i) => normWord(tb[i]));
  const W = m + 1, dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = na[i] === nb[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const pairs = []; // matched word positions [i in wa, j in wb]
  for (let i = 0, j = 0; i < n && j < m;) {
    if (na[i] === nb[j]) { pairs.push([i, j]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  const rawKept = pairs.length / Math.max(1, Math.max(n, m));
  // Heavy rewrites: a lone "the"/"your" matched far away is noise and makes the highlight look speckled.
  // Keep a matched run only if it is 3+ words long or contains a meaningful word. Light edits stay exact.
  let kept = pairs;
  if (rawKept < 0.7) {
    kept = [];
    for (let k = 0; k < pairs.length;) {
      let e = k + 1;
      while (e < pairs.length && pairs[e][0] === pairs[e - 1][0] + 1 && pairs[e][1] === pairs[e - 1][1] + 1) e++;
      const run = pairs.slice(k, e);
      if (run.length >= 3 || run.some(([i]) => na[i].length >= 4 && !STOP.has(na[i]))) kept.push(...run);
      k = e;
    }
  }
  const keepA = new Set(kept.map(([i]) => wa[i])), keepB = new Set(kept.map(([, j]) => wb[j]));
  const mark = (tokens, keep) => tokens.map((t, i) => ({ t, changed: /\S/.test(t) && !keep.has(i) }));
  return { a: mark(ta, keepA), b: mark(tb, keepB), kept: kept.length / Math.max(1, Math.max(n, m)), light: rawKept >= 0.7,
    pairs: kept.map(([i, j]) => [wa[i], wb[j]]) };
}
// One stream for a chat bubble: the new text with removed words (del) and added words (add) marked in place.
export function inlineDiff(a, b) {
  const d = wordDiff(a, b);
  if (!d) return null;
  const out = [];
  const push = (t, op) => { const last = out[out.length - 1]; if (last && last.op === op) last.t += t; else out.push({ t, op }); };
  let ia = 0, ib = 0;
  for (const [pa, pb] of [...d.pairs, [d.a.length, d.b.length]]) {
    const gone = d.a.slice(ia, pa).filter((x) => x.changed).map((x) => x.t);
    const seg = d.b.slice(ib, pb);
    let k = 0;
    while (k < seg.length && !/\S/.test(seg[k].t)) push(seg[k++].t, "same"); // the space before the change first
    if (gone.length) {
      if (out.length && !/\s$/.test(out[out.length - 1].t)) push(" ", "same");
      push(gone.join(" "), "del");
      if (k < seg.length || pb < d.b.length) push(" ", "same");
    }
    for (; k < seg.length; k++) push(seg[k].t, seg[k].changed ? "add" : "same");
    if (pb < d.b.length) push(d.b[pb].t, "same");
    ia = pa + 1; ib = pb + 1;
  }
  return { parts: out, kept: d.kept };
}

// What the answer left out, grouped by kind, for a warning like "left out 2 ID numbers, 1 date of birth".
const KIND_NAME = { PERSON: ["name", "names"], ORG: ["organisation", "organisations"], EMAIL: ["email", "emails"],
  PHONE: ["phone number", "phone numbers"], MONEY: ["amount", "amounts"], ACCOUNT: ["account or card detail", "account or card details"],
  ID: ["ID number", "ID numbers"], ADDRESS: ["address", "addresses"], DOB: ["date of birth", "dates of birth"],
  SECRET: ["password or code", "passwords or codes"], USER: ["username", "usernames"], HOST: ["server address", "server addresses"],
  HEALTH: ["health detail", "health details"], LEGAL: ["legal detail", "legal details"], DEAL: ["unannounced business detail", "unannounced business details"],
  PRIVATE: ["personal belief or status", "personal beliefs or statuses"], PROJECT: ["project name", "project names"], HIDDEN: ["hidden item", "hidden items"], CUSTOM: ["word from your rules", "words from your rules"] };
export function describeTypes(types) {
  return describeDropped(types.map((t) => `[${t}_1]`));
}
export function describeDropped(dropped) {
  const counts = {};
  for (const ph of dropped) {
    const type = (ph.match(/^\[([A-Z]+)_\d+\]$/) || [])[1] || "CUSTOM";
    counts[type] = (counts[type] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${n} ${(KIND_NAME[t] || KIND_NAME.HIDDEN)[n === 1 ? 0 : 1]}`).join(", ");
}

// ---------- side-by-side diff like an IDE: sentence rows paired, gaps padded, one scroll ----------
const normRow = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// Returns rows { kind: "same" | "mod" | "del" | "ins", a, b, aNo, bNo, words? } where a/b are sentence rows
// (null on the padded side). Unchanged sentences line up; changed ones are paired in order; extra ones
// get an empty row on the other side, so everything below stays aligned.
export function alignRows(aText, bText, maxRows = 2000) {
  const split = (t) => rowRanges(t).map((r) => t.slice(r.start, r.end));
  const A = split(aText), B = split(bText);
  const n = A.length, m = B.length;
  if (n > maxRows || m > maxRows) return null;
  const na = A.map(normRow), nb = B.map(normRow);
  const W = m + 1, dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * W + j] = na[i] === nb[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const out = [];
  let i = 0, j = 0, delQ = [], insQ = [];
  const flush = () => {
    const k = Math.min(delQ.length, insQ.length);
    for (let x = 0; x < k; x++) {
      const d = wordDiff(A[delQ[x]], B[insQ[x]]);
      out.push({ kind: "mod", a: A[delQ[x]], b: B[insQ[x]], aNo: delQ[x] + 1, bNo: insQ[x] + 1, words: d });
    }
    for (let x = k; x < delQ.length; x++) out.push({ kind: "del", a: A[delQ[x]], b: null, aNo: delQ[x] + 1, bNo: null });
    for (let x = k; x < insQ.length; x++) out.push({ kind: "ins", a: null, b: B[insQ[x]], aNo: null, bNo: insQ[x] + 1 });
    delQ = []; insQ = [];
  };
  while (i < n || j < m) {
    if (i < n && j < m && na[i] === nb[j]) { flush(); out.push({ kind: "same", a: A[i], b: B[j], aNo: i + 1, bNo: j + 1 }); i++; j++; }
    else if (j >= m || (i < n && dp[(i + 1) * W + j] >= dp[i * W + j + 1])) delQ.push(i++);
    else insQ.push(j++);
  }
  flush();
  return out;
}

// ---------- sensitive topics (health, legal matters, unannounced deals, personal beliefs) ----------
// Found by the on-device model (and a few fixed rules) and OFFERED for hiding, never hidden automatically:
// the user decides. Each item is a short phrase that really occurs in the text.
export const TOPIC_TYPES = ["HEALTH", "LEGAL", "DEAL", "PRIVATE"];
const TOPIC_KIND = { HEALTH: "HEALTH", MEDICAL: "HEALTH", LEGAL: "LEGAL", LAW: "LEGAL", DEAL: "DEAL", BUSINESS: "DEAL",
  PRIVATE: "PRIVATE", PERSONAL: "PRIVATE" };
const TOPIC_LINE = /^\s*(?:[-*•]\s*|\d+[.)]\s*)?\**\s*(HEALTH|MEDICAL|LEGAL|LAW|DEAL|BUSINESS|PRIVATE|PERSONAL)\s*\**\s*[:\-–]\s*(.+)$/i;
const TOO_VAGUE = /^(?:none|n\/a|nothing|health|medical|legal|deal|business|private|personal|the text|text|yes|no)$/i;
export function parseTopicList(raw) {
  const out = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    const m = line.match(TOPIC_LINE);
    if (!m) continue;
    for (let t of m[2].split(/\s*[|;]\s*/)) {
      t = t.replace(/^["“'‘`*\s]+|["”'’`*\s.,]+$/g, "");
      if (t.length >= 3 && t.length <= 100 && !TOO_VAGUE.test(t) && !/^<.*>$/.test(t)) out.push({ text: t, type: TOPIC_KIND[m[1].toUpperCase()] });
    }
  }
  return out;
}
// Keep only phrases that occur in the text, in the text's own spelling (models change case or paraphrase).
export function groundTopics(text, items) {
  const out = [];
  for (const it of items) {
    let t = it.text;
    if (!occursIn(text, t)) {
      const i = text.toLowerCase().indexOf(t.toLowerCase());
      if (i < 0) continue;
      t = text.slice(i, i + t.length);
      if (!occursIn(text, t)) continue;
    }
    if (STOP.has(t.toLowerCase()) || !out.every((o) => o.text !== t)) continue;
    out.push({ text: t, type: it.type });
  }
  return out;
}
// Fixed rules that need no model: diagnosis codes, "diagnosis: ...", a medicine with its dose.
const TOPIC_RULES = [
  ["HEALTH", /\bICD-?(?:9|10|11)(?:-CM)?\s{0,3}(?:code\s{0,3})?[:#]?\s{0,3}(?<v>[A-TV-Z]\d{2}(?:\.\d{1,4}[A-Z]?)?)\b/g],
  // ("condition" was dropped: it flagged "conditions stated herein" and "conditional breakpoint" in ordinary text)
  ["HEALTH", /\b(?:diagnosis|diagnosed with)(?![a-z])\s{0,3}[:\-–]?\s{0,3}(?<v>[A-Za-z0-9][\w'’-]*(?: [\w'’-]+){0,6}?)(?=\s*[,.;:)(\n]|\s+(?:and|ICD|on|in|since)\b|$)/gi],
  ["HEALTH", /\b[A-Za-z][a-z]{3,}\s\d+(?:\.\d+)?\s?(?:mg|mcg|µg|ml|mL|IU)\b/g],
  // Word lists: phrases that reveal a topic by themselves, so every one is flagged even when the on-device model
  // names only one per kind (seen on a real Mac: "1 health detail" for a text with cancer, chemotherapy and
  // medical leave). Only clear-cut words: a flag is an offer to hide, but too many flags are noise.
  ["HEALTH", new RegExp("\\b(?:" + [
    "chemo(?:therapy)?", "radiotherapy", "radiation therapy", "dialysis", "surgery", "biopsy", "mastectomy", "transplant",
    "physiotherapy", "psychotherapy", "rehab(?:ilitation)?", "miscarriage", "abortion", "pregnan(?:t|cy)", "maternity leave",
    "paternity leave", "medical leave", "sick leave", "disability leave", "medical certificate", "prescriptions?",
    "medication", "antidepressants?", "insulin", "cancer", "tumou?rs?", "leukemia", "lymphoma", "diabetes", "diabetic", "hypertension",
    "heart attack", "(?:had|suffered|after) a stroke", "asthma", "epilepsy", "dementia", "Alzheimer['’]?s", "Parkinson['’]?s",
    "autism", "autistic", "bipolar", "schizophreni[ac]", "clinical depression", "panic attacks?", "eating disorder", "anorexia",
    "bulimia", "addiction", "alcoholism", "overdose", "suicidal", "self-harm", "hepatitis", "blood test", "CT scan", "x-rays?",
    "hospitali[sz]ed", "psychiatrist", "oncologist", "(?:his|her|their|my) therapist", "disability"].join("|") + ")\\b", "gi")],
  ["HEALTH", /\b(?:MRI|HIV|AIDS|IVF|ADHD|PTSD|ICU)\b/g], // capitals only ("aids" is a verb)
  ["LEGAL", new RegExp("\\b(?:" + [
    "lawsuits?", "sued", "suing", "class[- ]action (?:lawsuit|suit|claim)s?", "litigation", "arbitration", "mediation", "subpoena(?:ed)?", "indict(?:ed|ment)",
    "arrested", "arrest warrant", "convicted", "conviction", "criminal record", "charged with", "plea deal", "court case",
    "court order", "restraining order", "custody (?:battle|dispute|case)", "divorce", "bankruptcy", "cease and desist",
    "deposition", "plaintiff", "defendant", "legal action", "police report", "probation", "parole", "misconduct",
    "disciplinary action", "whistleblow(?:er|ing)", "under investigation",
    "(?<!(?:trade|payment|cash|net|gross)\\s)settlement(?!\\s+(?:date|period|account|cycle|instructions?|bank))"].join("|") + ")\\b", "gi")],
  // unannounced deals: "acquire Northpeak Analytics", "merger with Acme Corp", layoffs
  ["DEAL", /\b(?:acquire|acquiring|acquisition of|buy(?:ing)? out|merger with|merge with|merging with|take(?:ing)? over|takeover of)\s+(?:the\s+)?(?:[A-Z][\w&'’-]*(?:\s(?=[A-Z])|\b)){1,4}/g],
  ["DEAL", /\b(?:lay(?:ing)? off \d[\d,]* (?:employees|staff|people|workers)|layoffs|redundancies|restructuring plan|downsizing|hiring freeze|term sheet|letter of intent|IPO)\b/gi],
  ["PRIVATE", new RegExp("\\b(?:" + [
    "sexual orientation", "(?:is|am|are|came out as|coming out as) (?:gay|lesbian|bisexual|transgender|trans|queer)", "gender transition",
    "(?:his|her|their|my) (?:religion|faith)", "(?:is|am|are|a) (?:devout|practicing|practising) (?:Muslim|Christian|Jew|Catholic|Hindu|Buddhist|Sikh)",
    "converted to (?:Islam|Christianity|Judaism|Buddhism|Hinduism|Catholicism)", "political views", "voted for", "immigration status",
    "visa status", "undocumented (?:immigrants?|migrants?|workers?|status)", "asylum", "green card", "work permit", "deportation", "union member(?:ship)?", "joined the union"].join("|") + ")\\b", "gi")],
];
export function topicRuleSpans(text) {
  const out = [];
  for (const [type, re] of TOPIC_RULES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const t = (m.groups?.v ?? m[0]).trim().replace(/[\s,.;:]+$/, "");
      if (t.length >= 3 && !TOO_VAGUE.test(t) && !out.some((o) => o.text === t)) out.push({ text: t, type, by: "rule" });
    }
  }
  return out;
}
// Is some occurrence of t in doc still (partly) visible, i.e. not entirely covered by hidden pieces?
export function uncoveredIn(doc, t, pieces) {
  for (const m of doc.matchAll(spanRegex(t))) {
    for (let i = m.index; i < m.index + m[0].length; i++) {
      if (/\s/.test(doc[i])) continue;
      if (!pieces.some(([a, b]) => i >= a && i < b)) return true;
    }
  }
  return false;
}

// ---------- lists: imported people, companies, projects ----------
// Unlike "Your rules" (many words -> ONE word, for variants of the same thing), every list entry is its own
// value: it gets its own placeholder, so the answer is restored to exactly the right entry.
export const LIST_KINDS = {
  people: { type: "PERSON", prefix: "Person", label: "People" },
  companies: { type: "ORG", prefix: "Company", label: "Companies" },
  projects: { type: "PROJECT", prefix: "Project", label: "Projects" },
  other: { type: "HIDDEN", prefix: "Item", label: "Other" },
};
export const MAX_LIST = 5000;

// Pasted cells (Excel/Sheets copy = tab-separated) or a CSV/TSV file -> rows of cells. Quoted cells may hold
// commas, tabs and newlines. A pasted column is never split on commas: "Chen, Yi-Wen" is one name.
export function parseTable(raw, fileType = null) {
  const text = String(raw || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  let d = "\t";
  if (fileType === "csv") {
    const first = text.split("\n").find((l) => l.trim()) || "";
    d = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : ",";
  }
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && !cell.trim()) { q = true; cell = ""; }
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.replace(/\s+/g, " ").trim())).filter((r) => r.some(Boolean));
}
const HEADER = /^(?:(?:full|first|last|display|legal|company|client|customer|vendor|supplier|project|employee|staff|contact|account)[ _-]?)?(?:names?|company|companies|clients?|customers?|vendors?|suppliers?|organi[sz]ations?|employees?|staff|projects?|contacts?|person|people|e-?mail|phone|title|department|id|no\.?|#)$/i;
export function looksLikeHeader(row) {
  return (row || []).some((c) => HEADER.test(c));
}
// Which column holds the names: the first one with a name-like header, else the first column.
export function nameColumn(rows, header) {
  if (header && rows[0]) {
    const i = rows[0].findIndex((c) => /name|company|client|customer|vendor|supplier|organi|employee|staff|project|person|people|contact/i.test(c) && !/e-?mail|phone|id\b/i.test(c));
    if (i >= 0) return i;
  }
  return 0;
}
export function cleanEntries(values) {
  const out = [], seen = new Set();
  for (const v of values) {
    const t = String(v ?? "").replace(/\s+/g, " ").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
    if (t.length < 2 || PH_SHAPE.test(t) || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}
export function validLists(lists) {
  const prefixes = new Set();
  return (lists || []).map((L, src) => {
    const kind = LIST_KINDS[L?.kind] ? L.kind : "other";
    let prefix = String(L?.prefix || LIST_KINDS[kind].prefix).trim().replace(/[^\p{L}\p{N} _-]/gu, "") || LIST_KINDS[kind].prefix;
    let stable = !!L?.stable;
    // two lists with the same code-name prefix would give two people the same code name: the later one numbers [TYPE_n]
    if (stable && prefixes.has(prefix.toLowerCase())) stable = false;
    if (stable) prefixes.add(prefix.toLowerCase());
    return { name: String(L?.name || "").trim(), kind, prefix, stable, entries: cleanEntries(L?.entries || []), src };
  }).filter((L) => L.entries.length);
}
export const codeName = (L, i) => `${L.prefix}-${String(i + 1).padStart(Math.max(3, String(L.entries.length).length), "0")}`;

function personParts(entry) {
  const parts = [];
  for (const w of entry.split(/[\s,]+/)) {
    const t = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
    if (t.length < 3 || NOT_NAME.has(t) || COMMON_WORDS.has(t) || COMMON_CAPS.has(t) || NAME_WORDS.has(t.toLowerCase()) || STOP.has(t.toLowerCase())) continue;
    if (!parts.includes(t)) parts.push(t);
  }
  return parts.length > 1 ? parts : []; // a one-word entry is matched as itself
}
// Parts of a list name that are also everyday words ("Grace" in "Grace Liu", "Brown" in "Will Brown"): personParts
// skips them; listSpans hides them only inside a sentence, and only when the full name is in the text.
function wordParts(entry) {
  const ws = entry.split(/[\s,]+/).map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""));
  if (ws.filter(Boolean).length < 2) return [];
  return [...new Set(ws.filter((t) => t.length >= 3 && /^\p{Lu}/u.test(t) && NAME_WORDS.has(t.toLowerCase()) &&
    !NOT_NAME.has(t) && !COMMON_WORDS.has(t) && !COMMON_CAPS.has(t)))]; // "Will" is a stop word too: the context decides
}
// All casings of a value as it appears in the text. Several words: any case ("ACME CORP"); one word or a
// name part: as written or ALL CAPS only, so a list entry "Apple" never hides "apple pie".
function findCasings(text, lower, value, part) {
  if (!lower.includes(value.toLowerCase())) return [];
  const anyCase = !part && /\s/.test(value.trim());
  const pre = /^[\p{L}\p{N}]/u.test(value) ? "(?<![\\p{L}\\p{N}])" : "";
  const post = /[\p{L}\p{N}]$/u.test(value) ? "(?![\\p{L}\\p{N}])" : "";
  const re = new RegExp(pre + escapeRe(value) + post, anyCase ? "giu" : "gu");
  const out = new Set();
  for (const m of text.matchAll(re)) out.add(m[0]);
  if (!anyCase && value !== value.toUpperCase())
    for (const m of text.matchAll(new RegExp(pre + escapeRe(value.toUpperCase()) + post, "gu"))) out.add(m[0]);
  return [...out];
}
export function listSpans(text, lists) {
  const out = [], lower = text.toLowerCase();
  for (const L of validLists(lists)) {
    const { type } = LIST_KINDS[L.kind];
    const owner = new Map(); // name part -> entry index, or -1 when two entries share it ("Chen")
    if (type === "PERSON") L.entries.forEach((e, i) => personParts(e).forEach((p) => owner.set(p, owner.has(p) && owner.get(p) !== i ? -1 : i)));
    const firstCasing = new Map(); // entry index -> how it first appears, so other casings and parts share its placeholder
    const present = new Set(); // entries whose full name is in the text
    const add = (t, i, isPart, inSentence = false) => {
      const ctx = inSentence ? { inSentence } : {};
      if (L.stable && i >= 0) return out.push({ text: t, type: "CUSTOM", kind: type, label: codeName(L, i), restore: true, restoreTo: L.entries[i], by: "list", ...ctx });
      if (i < 0) return out.push({ text: t, type, by: "list", ...ctx });
      if (!firstCasing.has(i) && !isPart) { firstCasing.set(i, t); return out.push({ text: t, type, by: "list" }); }
      out.push({ text: t, type, by: "list", sameAs: firstCasing.get(i) || L.entries[i], ...ctx });
    };
    L.entries.forEach((e, i) => findCasings(text, lower, e, false).forEach((t) => { present.add(i); add(t, i, false); }));
    for (const [p, i] of owner) findCasings(text, lower, p, true).forEach((t) => add(t, i, true));
    if (type === "PERSON") {
      const weak = new Map(); // everyday-word part -> entry index, or -1 when two entries in the text share it
      L.entries.forEach((e, i) => {
        if (!present.has(i)) return; // the full name is not in this text
        for (const p of wordParts(e)) if (!owner.has(p)) weak.set(p, weak.has(p) && weak.get(p) !== i ? -1 : i);
      });
      for (const [p, i] of weak) findCasings(text, lower, p, true).filter((t) => t === p).forEach((t) => add(t, i, true, true)); // not "THE BILL"
    }
  }
  return out;
}

// "Your rules" are many words -> one word, meant for spellings of the SAME thing. A rule holding several
// different names makes the answer ambiguous (restoring puts back only the first). Words that share a word
// ("Acme", "Acme Corp") or are an acronym of each other ("IBM") count as one thing.
export function nameClusters(words) {
  const ws = [...new Set((words || []).map((w) => String(w).trim()).filter(Boolean))];
  const tokens = ws.map((w) => new Set(w.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 3 && !STOP.has(t) && !COMMON_WORDS.has(t[0].toUpperCase() + t.slice(1)))));
  const initials = (w) => w.split(/[\s.&-]+/).filter((x) => /^[A-Z]/.test(x)).map((x) => x[0]).join("");
  const parent = ws.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < ws.length; i++)
    for (let j = i + 1; j < ws.length; j++) {
      const share = [...tokens[i]].some((t) => tokens[j].has(t));
      const acro = (a, b) => /^[A-Z]{2,}$/.test(a.replace(/\./g, "")) && initials(b).startsWith(a.replace(/\./g, ""));
      if (share || acro(ws[i], ws[j]) || acro(ws[j], ws[i])) parent[find(i)] = find(j);
    }
  const groups = new Map();
  ws.forEach((w, i) => { const r = find(i); groups.set(r, [...(groups.get(r) || []), w]); });
  return [...groups.values()];
}

// The same topic found twice ("acquire X" by a rule inside "negotiating to acquire X" by the model): keep only the
// longer phrase, since hiding it hides the shorter one too.
export function mergeTopics(list) {
  const out = [];
  for (const t of [...list].sort((a, b) => b.text.length - a.text.length)) {
    const low = t.text.toLowerCase();
    // "Sick Leave" and "sick leave" both stay: hiding matches the exact spelling, so each needs its own entry
    if (!out.some((o) => o.text === t.text || (o.text.length > t.text.length && o.text.toLowerCase().includes(low)))) out.push(t);
  }
  return out;
}
