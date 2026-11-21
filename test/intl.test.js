import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleSpans } from "../src/redact.js";

// Formats from many countries. Every value must be hidden WHOLE (one span covering all of it), by the right kind.
const HIDE = [
  // phones written the way people in each country write them at home, and with the country code
  ["PHONE", "UK", "Call 020 7946 0958 today.", "020 7946 0958"],
  ["PHONE", "UK +44", "Call +44 20 7946 0958 today.", "+44 20 7946 0958"],
  ["PHONE", "Germany", "Call 030 12345678 today.", "030 12345678"],
  ["PHONE", "Germany +49", "Call +49 30 12345678 today.", "+49 30 12345678"],
  ["PHONE", "Germany mobile", "Call 0151 23456789 today.", "0151 23456789"],
  ["PHONE", "France", "Call 01 23 45 67 89 today.", "01 23 45 67 89"],
  ["PHONE", "France +33", "Call +33 1 23 45 67 89 today.", "+33 1 23 45 67 89"],
  ["PHONE", "Japan", "Call 03-1234-5678 today.", "03-1234-5678"],
  ["PHONE", "Japan mobile", "Call 090-1234-5678 today.", "090-1234-5678"],
  ["PHONE", "Taiwan mobile", "Call 0912-345-678 today.", "0912-345-678"],
  ["PHONE", "Taiwan landline", "Call (02) 2345-6789 today.", "(02) 2345-6789"],
  ["PHONE", "Taiwan +886", "Call +886 912 345 678 today.", "+886 912 345 678"],
  ["PHONE", "China mobile", "Call 138 0013 8000 today.", "138 0013 8000"],
  ["PHONE", "China +86", "Call +86 138 0013 8000 today.", "+86 138 0013 8000"],
  ["PHONE", "India +91", "Call +91 98765 43210 today.", "+91 98765 43210"],
  ["PHONE", "India", "Call 98765 43210 today.", "98765 43210"],
  ["PHONE", "Australia mobile", "Call 0412 345 678 today.", "0412 345 678"],
  ["PHONE", "Australia +61", "Call +61 412 345 678 today.", "+61 412 345 678"],
  ["PHONE", "Brazil", "Call (11) 91234-5678 today.", "(11) 91234-5678"],
  ["PHONE", "Spain +34", "Call +34 612 34 56 78 today.", "+34 612 34 56 78"],
  ["PHONE", "Italy", "Call 06 1234 5678 today.", "06 1234 5678"],
  ["PHONE", "Netherlands", "Call 020-123 4567 today.", "020-123 4567"],
  ["PHONE", "Korea", "Call 010-1234-5678 today.", "010-1234-5678"],
  ["PHONE", "US (still)", "Call (415) 555-0163 today.", "(415) 555-0163"],
  ["PHONE", "US +1 (still)", "Call +1 415-555-0163 today.", "+1 415-555-0163"],
  // amounts: symbol before or after, dots or commas or apostrophes or spaces between thousands
  ["MONEY", "euro, European style", "Total 1.250,00 € due.", "1.250,00 €"],
  ["MONEY", "euro before, European decimals", "Total €1.250,00 due.", "€1.250,00"],
  ["MONEY", "euro, French spaces", "Total 1 250,00 € due.", "1 250,00 €"],
  ["MONEY", "Swiss", "Paid CHF 1'250.00 today.", "CHF 1'250.00"],
  ["MONEY", "Brazil", "Paid R$ 1.234,56 today.", "R$ 1.234,56"],
  ["MONEY", "Taiwan", "Paid NT$12,000 today.", "NT$12,000"],
  ["MONEY", "Hong Kong", "Paid HK$3,500 today.", "HK$3,500"],
  ["MONEY", "India lakh", "Paid ₹5,00,000 today.", "₹5,00,000"],
  ["MONEY", "Nordic kr", "Paid 500 kr today.", "500 kr"],
  ["MONEY", "Swedish SEK after", "Paid 12 500 SEK today.", "12 500 SEK"],
  ["MONEY", "Korean won", "Paid ₩50,000 today.", "₩50,000"],
  ["MONEY", "yen after", "Paid 3,000円 today.", "3,000円"],
  ["MONEY", "code after, dots", "Paid 4.200 EUR today.", "4.200 EUR"],
  ["MONEY", "US (still)", "Paid $4,200.50 today.", "$4,200.50"],
  ["MONEY", "pound (still)", "Paid £1.2 million today.", "£1.2 million"],
  // IDs that were missed
  ["ID", "China ID ending X, no label", "He gave 11010519491231002X as his ID.", "11010519491231002X"],
  ["ID", "Italy codice fiscale", "Codice fiscale RSSMRA85T10A562S.", "RSSMRA85T10A562S"],
  ["ID", "France NIR", "Sécurité sociale 1 84 12 75 123 456 78.", "1 84 12 75 123 456 78"],
  // UK postcode stays with the address
  ["ADDRESS", "UK address + postcode", "Lives at 10 Downing Street, London SW1A 2AA.", "10 Downing Street, London SW1A 2AA"],
];

// Ordinary text that must NOT be hidden.
const KEEP = [
  "The meeting is on 01.02.2024 at 10:30.",
  "Update to version 0.12.3 before Friday.",
  "Our office zip code area 02134 is busy.",
  "In 2024 we grew 12,5 % and hired 12 345 people.",
  "The score was 98 to 76 in the final.",
  "ISO 9001 and COVID-19 rules apply; see page 03.",
  "We sold 3.000 units and 1.5 million people saw it.",
  "Room 0412 is on floor 4.",
  "She ran 10 000 steps on 2024-05-06.",
  "Order 2 of 3 shipped; 1 250 items remain.",
  "Fixed in commit 068013744e and 022767028e.", // git hashes that start with digits (seen in Node's changelog)
];

for (const [type, name, text, value] of HIDE) {
  test(`hides ${type} (${name}): ${value}`, () => {
    const spans = ruleSpans(text);
    const whole = spans.find((s) => s.type === type && s.text.includes(value));
    assert.ok(whole, `${value} not hidden whole as ${type}; got ${JSON.stringify(spans.map((s) => `${s.type}:${s.text}`))}`);
  });
}

test("ordinary numbers, dates and versions stay visible", () => {
  for (const text of KEEP) {
    const spans = ruleSpans(text).filter((s) => ["PHONE", "MONEY", "ID", "ACCOUNT"].includes(s.type));
    assert.deepEqual(spans.map((s) => `${s.type}:${s.text}`), [], text);
  }
});
