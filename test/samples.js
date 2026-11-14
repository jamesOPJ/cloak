// Fictional test texts. All names, numbers and companies are made up.
export const SAMPLES = [
  {
    name: "Legal email",
    text: "Hi Margaret, following up on the Hollister & Vance settlement. Our client, Daniel Okafor, can accept $185,000 if payment reaches account 4471-2290-118 by March 3. Call me at (415) 555-0142 or reply to d.reyes@hollistervance.com. Best, Diana Reyes",
    expected: ["Margaret", "Hollister & Vance", "Daniel Okafor", "$185,000", "4471-2290-118", "(415) 555-0142", "d.reyes@hollistervance.com", "Diana Reyes"],
  },
  {
    name: "HR review",
    text: "Performance review for Priya Raman (employee ID E-20931), Senior Analyst at Northwind Logistics. Her salary will increase from $96,500 to $104,000. Her manager, Tom Becker, flagged two missed deadlines last quarter.",
    expected: ["Priya Raman", "E-20931", "Northwind Logistics", "$96,500", "$104,000", "Tom Becker"],
  },
  {
    name: "Support ticket",
    text: "Customer Luis Fernandez at 2217 Maple Ave, Austin, TX 78704 says his card ending 8812 was charged twice ($49.99) on order A-55102. His phone is 512-555-0199 and he wants a refund today.",
    expected: ["Luis Fernandez", "2217 Maple Ave", "8812", "$49.99", "A-55102", "512-555-0199"],
  },
  {
    name: "Clinic admin",
    text: "Patient Grace Liu, DOB 04/12/1987, MRN 7730215, was referred by Dr. Samuel Ortiz at Bayview Clinic for an MRI. Insurance member number XJH-448-2201. Please call her husband Kevin Liu to confirm the time.",
    expected: ["Grace Liu", "04/12/1987", "7730215", "Samuel Ortiz", "Bayview Clinic", "XJH-448-2201", "Kevin Liu"],
  },
  {
    name: "Purchasing email",
    text: "Hi Zhihao, Chengguang Semiconductor confirmed the purchase order today. If anything changes, contact the Human Resources Division Ext. 2216 or email zhihao.lin@hengyuan.example. Regards, Mei Chen, Hengyuan Electronics",
    expected: ["Zhihao", "Chengguang Semiconductor", "2216", "zhihao.lin@hengyuan.example", "Mei Chen", "Hengyuan Electronics"],
  },
  {
    // The user's own stress test on a real Mac (11-14), complete. Fictional data. Markdown bold breaks naive label rules.
    name: "HR letter",
    text: `**[CONFIDENTIAL — ADDRESSEE ONLY]**

**Hengyuan Technology Co., Ltd. — Human Resources Division**
Date: November 14, 2026
Ref. No.: HR-1151114-027

**To:** Ms. Yi-Wen Chen
**Employee ID:** HY-20190347
**National ID No.:** F268315479
**Date of Birth:** March 22, 1990
**Registered Address:** 4F, No. 6, Lane 188, Sec. 1, Wenhua Rd., Banqiao Dist., New Taipei City
**Mobile:** +886 938-271-604
**Email:** yiwen.chen@hengyuan.example

**Subject:** 2027 Compensation Adjustment, Sick Leave Approval, and "Project Blue Whale" Confidentiality Notice

Dear Yi-Wen,

Thank you for your contributions to R&D Department II this year. The Compensation Committee reviewed your case on November 6. Its decisions are below.

**1. Salary Adjustment**
Starting January 1, 2027, your monthly base salary will rise from NT$78,500 to **NT$86,300**. Your annual performance bonus of **NT$214,000** will be paid into your payroll account on February 10, 2027:
- Bank: Shuguang Commercial Bank, Banqiao Branch
- Account No.: 2073-881-504621
- Account Holder: Chen, Yi-Wen

You will also receive 3,200 restricted shares, vesting over three years.

**2. Sick Leave Approval**
We have approved the medical certificate you submitted on October 28 (Taipei Heng-An Hospital, Medical Record No. 0047815532; diagnosis: lumbar disc herniation, ICD-10 M51.26). You are granted 14 days of paid occupational sick leave at full salary.

**3. Corporate Travel Card**
Your new card has been issued:
- Card Number: 5555 5555 5555 4444
- Expiry: 08/29
- CVV: 731
- Monthly Limit: NT$150,000

**4. System Access**
Your VPN account is now active:
- Username: hy_yiwen.chen
- Temporary Password: \`Hy@2026!Blue#47\`

Please change this password the first time you log in.

**5. Project Blue Whale — Confidentiality Reminder**
You have been named a core member of Project Blue Whale. The Company is negotiating to acquire Chengguang Semiconductor. The preliminary offer is **NT$62.5 per share, about NT$3.84 billion in total**, and we plan to announce the deal in March 2027. This is material non-public information. Under the Securities and Exchange Act, you must not disclose it or trade in any related securities. Your signed Non-Disclosure Agreement is No. NDA-2026-0912.

If you have any questions, please contact the HR Division.

Sincerely,

**Chih-Hao Lin**
Director, Human Resources Division
Ext. 2216 | zhihao.lin@hengyuan.example`,
    expected: ["Hengyuan Technology", "HR-1151114-027", "Yi-Wen", "HY-20190347", "F268315479", "March 22, 1990", "Lane 188",
      "938-271-604", "yiwen.chen@hengyuan.example", "78,500", "86,300", "Shuguang Commercial Bank", "2073-881-504621", "Taipei Heng-An Hospital",
      "0047815532", "5555 5555 5555 4444", "08/29", "731", "hy_yiwen.chen", "Hy@2026!Blue#47", "Chengguang Semiconductor",
      "NDA-2026-0912", "Chih-Hao Lin", "2216", "zhihao.lin@hengyuan.example", "214,000", "150,000", "62.5", "3.84 billion",
      "Project Blue Whale"],
  },
];
