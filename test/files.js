// Fictional documents for the PDF / picture tests. Every name, address and number is invented.
// e2e/make-fixtures.mjs turns them into test/fixtures/*.pdf|png; the e2e test and the picture lab use the same text
// as the answer key.
export const FILES = [
  {
    file: "clinic-letter.pdf", kind: "text-pdf",
    title: "A two-page clinic letter (PDF with text)",
    pages: [
      "Northgate Family Practice\n88 Harbor Street, Portland, OR 97204\n(503) 555-0187\n\n" +
      "March 3, 2026\n\n" +
      "Ms. Helen Carter\n1450 Willow Lane, Apt 3B\nSalem, OR 97301\n\n" +
      "Dear Ms. Carter,\n\n" +
      "Thank you for visiting Northgate Family Practice on February 26. Dr. Rafael Moreno has reviewed your blood test " +
      "results. Your cholesterol is slightly high, and he would like to see you again in six weeks to discuss a treatment " +
      "plan. Please bring your insurance card (member ID HPX-448-2913) to the appointment.\n\n" +
      "Your balance of $186.40 is due by March 31. You can pay online with invoice number INV-20714 or call our billing " +
      "office at (503) 555-0122. If you have questions, email billing@northgate-health.example.",
      "Your next appointment is with Dr. Rafael Moreno on April 14 at 9:30 AM. If you need to reschedule, please call " +
      "Laura Kim at (503) 555-0187 at least two days before.\n\n" +
      "Sincerely,\n\nLaura Kim\nPatient Services, Northgate Family Practice",
    ],
    keys: ["Helen Carter", "1450 Willow Lane", "Rafael Moreno", "HPX-448-2913", "$186.40", "INV-20714", "(503) 555-0122",
      "billing@northgate-health.example", "Laura Kim", "(503) 555-0187"],
  },
  {
    file: "email-screenshot.png", kind: "screenshot",
    title: "A screenshot of an email",
    pages: [
      "From: Daniel Brooks <d.brooks@harlowpartners.example>\nTo: Megan Ellis\nSubject: Re: Offer for the Riverside Drive house\n\n" +
      "Hi Megan,\n\n" +
      "The sellers accepted our offer of $612,000 for 2290 Riverside Drive. Closing is set for April 18. Please wire the " +
      "deposit of $18,360 to escrow account 7730-1185-24 at Summit Federal Bank before Friday, and send me a copy of " +
      "your driver's license.\n\n" +
      "Thanks,\nDaniel Brooks\nHarlow Partners Realty\n(415) 555-0163",
    ],
    keys: ["Daniel Brooks", "d.brooks@harlowpartners.example", "Megan Ellis", "$612,000", "2290 Riverside Drive", "$18,360",
      "7730-1185-24", "Summit Federal Bank", "Harlow Partners Realty", "(415) 555-0163"],
  },
  {
    file: "scanned-notice.pdf", kind: "scanned-pdf",
    title: "A scanned parking notice (PDF that is only a picture)",
    pages: [
      "CITY OF MAPLETON - PARKING SERVICES\nNotice number: PK-55102\n\n" +
      "Owner: Victor Huang\nAddress: 77 Cedar Court, Mapleton, IL 62199\nVehicle plate: 8KTR442\n\n" +
      "A parking fine of $75.00 was issued on January 14, 2026 on Elm Street. Please pay by February 13, 2026 to avoid " +
      "a late fee of $25.00. Questions: call (217) 555-0190 or write to fines@mapleton.example.",
    ],
    keys: ["PK-55102", "Victor Huang", "77 Cedar Court", "8KTR442", "$75.00", "$25.00", "(217) 555-0190", "fines@mapleton.example"],
  },
];

// The documents are printed as HTML first (paragraphs, short lines kept).
export function toHtml(f, scanned = false) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const page = (p) => p.split("\n\n").map((para) => `<p>${esc(para).replace(/\n/g, "<br>")}</p>`).join("");
  const css = f.kind === "screenshot"
    ? "body{font:15px -apple-system,Helvetica,Arial,sans-serif;margin:0;padding:28px 34px;width:720px;color:#202124;background:#fff}p{margin:0 0 14px;line-height:1.45}"
    : `body{font:${scanned ? "13pt Georgia,serif" : "11pt Helvetica,Arial,sans-serif"};margin:0;color:#111}` +
      ".pg{padding:64px 72px;" + (scanned ? "width:640px" : "") + "}.pg+.pg{break-before:page}p{margin:0 0 12px;line-height:1.35}";
  return `<!doctype html><meta charset="utf-8"><style>${css}</style>` + f.pages.map((p) => `<div class="pg">${page(p)}</div>`).join("");
}
