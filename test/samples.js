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
];
