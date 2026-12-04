import type { Language } from '../types';

export type DemoTabKey =
  | 'dashboard'
  | 'funds'
  | 'transactions'
  | 'members'
  | 'reports'
  | 'calling';

export type FeatureCategory =
  | 'all'
  | 'governance'
  | 'funds'
  | 'members'
  | 'calling'
  | 'security'
  | 'coming_soon';

export interface DemoLocalizedText {
  en: string;
  hi: string;
  ur: string;
}

export interface DemoFeatureItem {
  id: string;
  category: Exclude<FeatureCategory, 'all'>;
  status: 'live' | 'coming_soon';
  demoTab?: DemoTabKey;
  iconKey:
    | 'building'
    | 'crown'
    | 'plus_circle'
    | 'layout'
    | 'shield_user'
    | 'users'
    | 'id_card'
    | 'badge'
    | 'wallet'
    | 'coins'
    | 'graduation'
    | 'heart_pulse'
    | 'heart_handshake'
    | 'arrow_up_down'
    | 'calculator'
    | 'arrow_down_left'
    | 'arrow_up_right'
    | 'receipt'
    | 'file_spreadsheet'
    | 'phone'
    | 'video'
    | 'history'
    | 'bell'
    | 'settings'
    | 'lock'
    | 'smartphone'
    | 'credit_card'
    | 'message_circle';
  title: DemoLocalizedText;
  summary: DemoLocalizedText;
}

export interface DemoFundRecord {
  id: string;
  code: string;
  name: DemoLocalizedText;
  totalIncome: number;
  totalExpense: number;
  balance: number;
  contributorsCount: number;
  description: DemoLocalizedText;
}

export interface DemoDepositRecord {
  id: string;
  receiptNo: string;
  memberId: string;
  memberName: string;
  fundId: string;
  fundName: DemoLocalizedText;
  amount: number;
  date: string;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  collectedBy: string;
  remarks: DemoLocalizedText;
}

export interface DemoExpenseRecord {
  id: string;
  voucherNo: string;
  title: DemoLocalizedText;
  fundId: string;
  fundName: DemoLocalizedText;
  amount: number;
  date: string;
  payee: string;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  recordedBy: string;
  billAttached: boolean;
  remarks: DemoLocalizedText;
}

export interface DemoMemberRecord {
  memberId: string;
  name: string;
  role: 'Owner' | 'Admin' | 'Member';
  maskedPhone: string;
  ward: string;
  monthlyRate: number;
  totalDeposited: number;
  pendingDue: number;
  status: 'Paid' | 'Partial' | 'Up to Date';
  joinedDate: string;
  recentPayments: Array<{
    month: string;
    receiptNo: string;
    amount: number;
    method: 'Cash' | 'UPI' | 'Bank';
    date: string;
  }>;
}

export interface DemoMarriageRecord {
  id: string;
  type: 'donor' | 'assistance';
  name: string;
  relationOrVillage: string;
  amount: number;
  date: string;
  receiptOrRef: string;
  note: DemoLocalizedText;
}

export interface DemoCallContact {
  id: string;
  userId: string;
  name: string;
  role: 'Owner' | 'Admin' | 'Member';
  statusText: DemoLocalizedText;
  initials: string;
}

export interface DemoCallHistoryItem {
  id: string;
  peerName: string;
  peerId: string;
  callType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming' | 'missed';
  duration: string;
  timeLabel: string;
}

export function pickText(lang: Language, text: DemoLocalizedText): string {
  return text[lang] || text.en;
}

export function formatDemoINR(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

/**
 * 100% STATIC, ISOLATED CLIENT-SIDE DEMO DATA.
 * Zero real committee names, zero Firebase reads, zero SQLite reads.
 */
export const DEMO_COMMITTEE = {
  committeeId: 'DEMO-CMT-0001',
  name: {
    en: 'Adarsh Gram Vikas Committee (DEMO)',
    hi: 'आदर्श ग्राम विकास कमिटी (DEMO)',
    ur: 'آدرش گرام وکاس کمیٹی (DEMO)',
  } as DemoLocalizedText,
  location: {
    en: 'Sample Village Block · Demo District (Sample Data Only)',
    hi: 'नमूना ग्राम पंचायत · डेमो जिला (केवल उदाहरण डेटा)',
    ur: 'نمونہ گرام پنچایت · ڈیمو ضلع (صرف مثالی ڈیٹا)',
  } as DemoLocalizedText,
  ownerName: 'Demo Owner (DEMO-OWN-01)',
  adminName: 'Demo Secretary (DEMO-ADM-01)',
  totalMembers: 42,
  activeAdmins: 2,
  periodLabel: {
    en: 'Sample Financial Month · Demo Ledger',
    hi: 'उदाहरण वित्तीय माह · डेमो खाता',
    ur: 'مثالی مالی مہینہ · ڈیمو کھاتہ',
  } as DemoLocalizedText,
};

export const DEMO_FUNDS: DemoFundRecord[] = [
  {
    id: 'demo-general',
    code: 'DEMO-F01',
    name: { en: 'General Fund (DEMO)', hi: 'सामान्य फंड (DEMO)', ur: 'جنرل فنڈ (DEMO)' },
    totalIncome: 145000,
    totalExpense: 52500,
    balance: 92500,
    contributorsCount: 42,
    description: {
      en: 'Monthly member chanda, electricity, maintenance, and regular village committee expenses.',
      hi: 'मासिक सदस्य चंदा, बिजली, रखरखाव और कमिटी के नियमित खर्च का हिसाब।',
      ur: 'ماہانہ ممبر چندہ، بجلی، دیکھ بھال اور کمیٹی کے روزمرہ اخراجات کا حساب۔',
    },
  },
  {
    id: 'demo-education',
    code: 'DEMO-F02',
    name: { en: 'Education Fund (DEMO)', hi: 'शिक्षा फंड (DEMO)', ur: 'تعلیمی فنڈ (DEMO)' },
    totalIncome: 84000,
    totalExpense: 31000,
    balance: 53000,
    contributorsCount: 28,
    description: {
      en: 'Dedicated support for school fees, books, madrasa & library supplies for needy students.',
      hi: 'जरूरतमंद बच्चों की फीस, किताबें और पढ़ाई की सहायता के लिए अलग फंड।',
      ur: 'ضرورت مند بچوں کی فیس، کتابوں اور تعلیم کی مدد کے لیے علیحدہ فنڈ۔',
    },
  },
  {
    id: 'demo-medical',
    code: 'DEMO-F03',
    name: { en: 'Medical Fund (DEMO)', hi: 'मेडिकल फंड (DEMO)', ur: 'میڈیکل فنڈ (DEMO)' },
    totalIncome: 62000,
    totalExpense: 24500,
    balance: 37500,
    contributorsCount: 24,
    description: {
      en: 'Urgent hospital, medicine, and ambulance help for families facing medical emergencies.',
      hi: 'बीमारी, दवा और अस्पताल के आपातकालीन खर्च में परिवारों की मदद।',
      ur: 'بیماری، دوا اور ہسپتال کے ہنگامی اخراجات میں خاندانوں کی مدد۔',
    },
  },
  {
    id: 'demo-marriage',
    code: 'DEMO-F04',
    name: { en: 'Marriage Fund (DEMO)', hi: 'शादी फंड (DEMO)', ur: 'شادی فنڈ (DEMO)' },
    totalIncome: 118000,
    totalExpense: 45000,
    balance: 73000,
    contributorsCount: 36,
    description: {
      en: 'Separate transparent register for marriage donors and financial assistance to families.',
      hi: 'शादी सहायता के लिए दान देने वालों और लाभार्थी परिवारों का अलग पूरा रिकॉर्ड।',
      ur: 'شادی کی مدد کے لیے عطیہ دہندگان اور مستحق خاندانوں کا علیحدہ مکمل ریکارڈ۔',
    },
  },
  {
    id: 'demo-emergency',
    code: 'DEMO-F05',
    name: { en: 'Emergency Fund (DEMO)', hi: 'आपातकालीन फंड (DEMO)', ur: 'ہنگامی فنڈ (DEMO)' },
    totalIncome: 51000,
    totalExpense: 12000,
    balance: 39000,
    contributorsCount: 19,
    description: {
      en: 'Reserved community backup fund for natural calamities, urgent repairs, and relief work.',
      hi: 'प्राकृतिक आपदा, अचानक मरम्मत और तत्काल राहत के लिए सुरक्षित रिजर्व फंड।',
      ur: 'قدرتی آفات، فوری مرمت اور ہنگامی امداد کے لیے محفوظ فنڈ۔',
    },
  },
];

export const DEMO_TOTALS = {
  totalIncome: DEMO_FUNDS.reduce((s, f) => s + f.totalIncome, 0), // ₹4,60,000
  totalExpense: DEMO_FUNDS.reduce((s, f) => s + f.totalExpense, 0), // ₹1,65,000
  netBalance: DEMO_FUNDS.reduce((s, f) => s + f.balance, 0), // ₹2,95,000
};

export const DEMO_MARRIAGE_RECORDS: DemoMarriageRecord[] = [
  {
    id: 'dm-1',
    type: 'donor',
    name: 'Demo Donor A (DEMO-M001)',
    relationOrVillage: 'Ward 1 · Sample Village',
    amount: 11000,
    date: '2025-03-14',
    receiptOrRef: 'DEMO-MRG-101',
    note: {
      en: 'Voluntary marriage fund contribution (UPI)',
      hi: 'शादी फंड में स्वैच्छिक योगदान (UPI)',
      ur: 'شادی فنڈ میں رضاکارانہ تعاون (UPI)',
    },
  },
  {
    id: 'dm-2',
    type: 'donor',
    name: 'Demo Donor B (DEMO-M003)',
    relationOrVillage: 'Ward 2 · Sample Village',
    amount: 5100,
    date: '2025-03-18',
    receiptOrRef: 'DEMO-MRG-102',
    note: {
      en: 'Cash contribution with printed receipt',
      hi: 'नकद जमा और पक्की रसीद जारी',
      ur: 'نقد جمع اور پکی رسید جاری',
    },
  },
  {
    id: 'dm-3',
    type: 'assistance',
    name: 'Sample Beneficiary Family #1 (DEMO)',
    relationOrVillage: 'Daughter Marriage Support · Approved by Owner & Admin',
    amount: 25000,
    date: '2025-03-22',
    receiptOrRef: 'DEMO-AST-014',
    note: {
      en: 'Direct bank transfer approved with dual-admin check',
      hi: 'दो एडमिन की मंजूरी के बाद सीधे बैंक खाते में सहायता',
      ur: 'دو ایڈمن کی منظوری کے بعد براہ راست بینک اکاؤنٹ میں امداد',
    },
  },
  {
    id: 'dm-4',
    type: 'assistance',
    name: 'Sample Beneficiary Family #2 (DEMO)',
    relationOrVillage: 'Marriage Essentials Kit Support (DEMO)',
    amount: 20000,
    date: '2025-03-28',
    receiptOrRef: 'DEMO-AST-015',
    note: {
      en: 'Recorded with signed voucher & audit trail',
      hi: 'हस्ताक्षरित वाउचर और ऑडिट रिकॉर्ड के साथ दर्ज',
      ur: 'دستخط شدہ واؤچر اور آڈٹ ریکارڈ کے ساتھ درج',
    },
  },
];

export const DEMO_DEPOSITS: DemoDepositRecord[] = [
  {
    id: 'dep-1',
    receiptNo: 'DEMO-RCP-2025-104',
    memberId: 'DEMO-M001',
    memberName: 'Demo Member Ramesh (DEMO)',
    fundId: 'demo-general',
    fundName: { en: 'General Fund', hi: 'सामान्य फंड', ur: 'جنرل فنڈ' },
    amount: 1500,
    date: '2025-03-25',
    paymentMethod: 'UPI',
    collectedBy: 'Demo Secretary (DEMO-ADM-01)',
    remarks: {
      en: 'Monthly committee chanda — March (Sample)',
      hi: 'मार्च माह का मासिक चंदा (उदाहरण)',
      ur: 'مارچ کا ماہانہ چندہ (مثالی)',
    },
  },
  {
    id: 'dep-2',
    receiptNo: 'DEMO-RCP-2025-105',
    memberId: 'DEMO-M002',
    memberName: 'Demo Member Tariq (DEMO)',
    fundId: 'demo-marriage',
    fundName: { en: 'Marriage Fund', hi: 'शादी फंड', ur: 'شادی فنڈ' },
    amount: 5000,
    date: '2025-03-24',
    paymentMethod: 'Bank',
    collectedBy: 'Demo Owner (DEMO-OWN-01)',
    remarks: {
      en: 'Marriage assistance donation (Sample)',
      hi: 'शादी सहायता फंड में सहयोग राशि (उदाहरण)',
      ur: 'شادی امدادی فنڈ میں تعاون (مثالی)',
    },
  },
  {
    id: 'dep-3',
    receiptNo: 'DEMO-RCP-2025-106',
    memberId: 'DEMO-M003',
    memberName: 'Demo Member Sunita (DEMO)',
    fundId: 'demo-education',
    fundName: { en: 'Education Fund', hi: 'शिक्षा फंड', ur: 'تعلیمی فنڈ' },
    amount: 2500,
    date: '2025-03-21',
    paymentMethod: 'Cash',
    collectedBy: 'Demo Secretary (DEMO-ADM-01)',
    remarks: {
      en: 'Student scholarship contribution (Sample)',
      hi: 'छात्रवृत्ति व किताबों के लिए दान (उदाहरण)',
      ur: 'طلباء کی کتابوں اور فیس کے لیے عطیہ (مثالی)',
    },
  },
  {
    id: 'dep-4',
    receiptNo: 'DEMO-RCP-2025-107',
    memberId: 'DEMO-M004',
    memberName: 'Demo Member Nadeem (DEMO)',
    fundId: 'demo-medical',
    fundName: { en: 'Medical Fund', hi: 'मेडिकल फंड', ur: 'میڈیکل فنڈ' },
    amount: 2000,
    date: '2025-03-19',
    paymentMethod: 'UPI',
    collectedBy: 'Demo Secretary (DEMO-ADM-01)',
    remarks: {
      en: 'Emergency medical relief contribution (Sample)',
      hi: 'मेडिकल सहायता फंड में जमा (उदाहरण)',
      ur: 'میڈیکل امدادی فنڈ میں جمع (مثالی)',
    },
  },
  {
    id: 'dep-5',
    receiptNo: 'DEMO-RCP-2025-108',
    memberId: 'DEMO-M005',
    memberName: 'Demo Member Anwar (DEMO)',
    fundId: 'demo-emergency',
    fundName: { en: 'Emergency Fund', hi: 'आपातकालीन फंड', ur: 'ہنگامی فنڈ' },
    amount: 3000,
    date: '2025-03-16',
    paymentMethod: 'Bank',
    collectedBy: 'Demo Owner (DEMO-OWN-01)',
    remarks: {
      en: 'Annual reserve contribution (Sample)',
      hi: 'वार्षिक आपातकालीन फंड योगदान (उदाहरण)',
      ur: 'سالانہ ہنگامی فنڈ تعاون (مثالی)',
    },
  },
];

export const DEMO_EXPENSES: DemoExpenseRecord[] = [
  {
    id: 'exp-1',
    voucherNo: 'DEMO-EXP-301',
    title: {
      en: 'Community Hall Electricity & Water Bill (DEMO)',
      hi: 'सामुदायिक भवन बिजली व पानी बिल (DEMO)',
      ur: 'کمیونٹی ہال بجلی و پانی بل (DEMO)',
    },
    fundId: 'demo-general',
    fundName: { en: 'General Fund', hi: 'सामान्य फंड', ur: 'جنرل فنڈ' },
    amount: 4200,
    date: '2025-03-26',
    payee: 'Sample State Electricity Board (DEMO)',
    paymentMethod: 'UPI',
    recordedBy: 'Demo Secretary (DEMO-ADM-01)',
    billAttached: true,
    remarks: {
      en: 'Monthly meter bill photo uploaded & verified',
      hi: 'बिल की फोटो अपलोड और सत्यापित',
      ur: 'بل کی تصویر اپ لوڈ اور تصدیق شدہ',
    },
  },
  {
    id: 'exp-2',
    voucherNo: 'DEMO-EXP-302',
    title: {
      en: 'Student Books & Exam Fee Support (DEMO)',
      hi: 'छात्रों की किताबें और परीक्षा फीस मदद (DEMO)',
      ur: 'طلباء کی کتابیں اور امتحانی فیس مدد (DEMO)',
    },
    fundId: 'demo-education',
    fundName: { en: 'Education Fund', hi: 'शिक्षा फंड', ur: 'تعلیمی فنڈ' },
    amount: 8500,
    date: '2025-03-22',
    payee: 'Sample Village Book Depot (DEMO)',
    paymentMethod: 'Bank',
    recordedBy: 'Demo Owner (DEMO-OWN-01)',
    billAttached: true,
    remarks: {
      en: 'Approved by Owner & Admin (Dual-Check above ₹5,000)',
      hi: '₹5,000 से अधिक खर्च — ओनर व एडमिन द्वारा स्वीकृत',
      ur: '₹5,000 سے زائد خرچ — اونر اور ایڈمن سے منظور شدہ',
    },
  },
  {
    id: 'exp-3',
    voucherNo: 'DEMO-EXP-303',
    title: {
      en: 'Emergency Medicine & Ambulance Aid (DEMO)',
      hi: 'आपातकालीन दवा और एम्बुलेंस सहायता (DEMO)',
      ur: 'ہنگامی دوا اور ایمبولینس مدد (DEMO)',
    },
    fundId: 'demo-medical',
    fundName: { en: 'Medical Fund', hi: 'मेडिकल फंड', ur: 'میڈیکل فنڈ' },
    amount: 6500,
    date: '2025-03-19',
    payee: 'Sample District Pharmacy (DEMO)',
    paymentMethod: 'Cash',
    recordedBy: 'Demo Secretary (DEMO-ADM-01)',
    billAttached: true,
    remarks: {
      en: 'Hospital receipt attached in expense record',
      hi: 'अस्पताल की पक्की रसीद संलग्न है',
      ur: 'ہسپتال کی رسید ریکارڈ کے ساتھ منسلک ہے',
    },
  },
  {
    id: 'exp-4',
    voucherNo: 'DEMO-EXP-304',
    title: {
      en: 'Marriage Assistance Grant — Sample Family #1',
      hi: 'शादी सहायता अनुदान — नमूना परिवार #1',
      ur: 'شادی امدادی گرانٹ — مثالی خاندان #1',
    },
    fundId: 'demo-marriage',
    fundName: { en: 'Marriage Fund', hi: 'शादी फंड', ur: 'شادی فنڈ' },
    amount: 25000,
    date: '2025-03-15',
    payee: 'Sample Beneficiary Family #1 (DEMO)',
    paymentMethod: 'Bank',
    recordedBy: 'Demo Owner (DEMO-OWN-01)',
    billAttached: true,
    remarks: {
      en: 'Disbursed from dedicated Marriage Fund only',
      hi: 'केवल शादी फंड से पारदर्शी भुगतान',
      ur: 'صرف شادی فنڈ سے شفاف ادائیگی',
    },
  },
];

export const DEMO_MEMBERS: DemoMemberRecord[] = [
  {
    memberId: 'DEMO-M001',
    name: 'Demo Member Ramesh (DEMO)',
    role: 'Member',
    maskedPhone: '+91 98XXX XX001 (DEMO)',
    ward: 'Ward 1 · Sample Village',
    monthlyRate: 500,
    totalDeposited: 18500,
    pendingDue: 0,
    status: 'Up to Date',
    joinedDate: '2023-04-01',
    recentPayments: [
      { month: 'Mar 2025', receiptNo: 'DEMO-RCP-104', amount: 1500, method: 'UPI', date: '2025-03-25' },
      { month: 'Feb 2025', receiptNo: 'DEMO-RCP-088', amount: 500, method: 'Cash', date: '2025-02-10' },
      { month: 'Jan 2025', receiptNo: 'DEMO-RCP-071', amount: 500, method: 'UPI', date: '2025-01-09' },
    ],
  },
  {
    memberId: 'DEMO-M002',
    name: 'Demo Member Tariq (DEMO)',
    role: 'Member',
    maskedPhone: '+91 97XXX XX002 (DEMO)',
    ward: 'Ward 2 · Sample Village',
    monthlyRate: 500,
    totalDeposited: 24000,
    pendingDue: 0,
    status: 'Paid',
    joinedDate: '2022-11-15',
    recentPayments: [
      { month: 'Mar 2025', receiptNo: 'DEMO-RCP-105', amount: 5000, method: 'Bank', date: '2025-03-24' },
      { month: 'Feb 2025', receiptNo: 'DEMO-RCP-089', amount: 500, method: 'Bank', date: '2025-02-11' },
    ],
  },
  {
    memberId: 'DEMO-M003',
    name: 'Demo Member Sunita (DEMO)',
    role: 'Admin',
    maskedPhone: '+91 96XXX XX003 (DEMO)',
    ward: 'Ward 3 · Sample Village',
    monthlyRate: 500,
    totalDeposited: 16500,
    pendingDue: 0,
    status: 'Up to Date',
    joinedDate: '2023-01-10',
    recentPayments: [
      { month: 'Mar 2025', receiptNo: 'DEMO-RCP-106', amount: 2500, method: 'Cash', date: '2025-03-21' },
      { month: 'Feb 2025', receiptNo: 'DEMO-RCP-090', amount: 500, method: 'UPI', date: '2025-02-07' },
    ],
  },
  {
    memberId: 'DEMO-M004',
    name: 'Demo Member Nadeem (DEMO)',
    role: 'Member',
    maskedPhone: '+91 95XXX XX004 (DEMO)',
    ward: 'Ward 1 · Sample Village',
    monthlyRate: 500,
    totalDeposited: 9500,
    pendingDue: 500,
    status: 'Partial',
    joinedDate: '2023-08-20',
    recentPayments: [
      { month: 'Mar 2025', receiptNo: 'DEMO-RCP-107', amount: 2000, method: 'UPI', date: '2025-03-19' },
      { month: 'Jan 2025', receiptNo: 'DEMO-RCP-075', amount: 500, method: 'Cash', date: '2025-01-14' },
    ],
  },
  {
    memberId: 'DEMO-M005',
    name: 'Demo Owner Farhan (DEMO)',
    role: 'Owner',
    maskedPhone: '+91 94XXX XX005 (DEMO)',
    ward: 'Committee Head Office (DEMO)',
    monthlyRate: 1000,
    totalDeposited: 38000,
    pendingDue: 0,
    status: 'Up to Date',
    joinedDate: '2022-04-01',
    recentPayments: [
      { month: 'Mar 2025', receiptNo: 'DEMO-RCP-108', amount: 3000, method: 'Bank', date: '2025-03-16' },
      { month: 'Feb 2025', receiptNo: 'DEMO-RCP-086', amount: 1000, method: 'Bank', date: '2025-02-05' },
    ],
  },
];

export const DEMO_CALL_CONTACTS: DemoCallContact[] = [
  {
    id: 'dc-1',
    userId: 'DEMO-OWN-01',
    name: 'Demo Owner Farhan',
    role: 'Owner',
    statusText: { en: 'Same Committee · Available (Demo)', hi: 'समान कमिटी · उपलब्ध (डेमो)', ur: 'ایک ہی کمیٹی · دستیاب (ڈیمو)' },
    initials: 'OF',
  },
  {
    id: 'dc-2',
    userId: 'DEMO-ADM-01',
    name: 'Demo Secretary Sunita',
    role: 'Admin',
    statusText: { en: 'Same Committee · Available (Demo)', hi: 'समान कमिटी · उपलब्ध (डेमो)', ur: 'ایک ہی کمیٹی · دستیاب (ڈیمو)' },
    initials: 'SS',
  },
  {
    id: 'dc-3',
    userId: 'DEMO-M001',
    name: 'Demo Member Ramesh',
    role: 'Member',
    statusText: { en: 'Same Committee · Available (Demo)', hi: 'समान कमिटी · उपलब्ध (डेमो)', ur: 'ایک ہی کمیٹی · دستیاب (ڈیمو)' },
    initials: 'MR',
  },
  {
    id: 'dc-4',
    userId: 'DEMO-M002',
    name: 'Demo Member Tariq',
    role: 'Member',
    statusText: { en: 'Same Committee · Available (Demo)', hi: 'समान कमिटी · उपलब्ध (डेमो)', ur: 'ایک ہی کمیٹی · دستیاب (ڈیمو)' },
    initials: 'MT',
  },
];

export const DEMO_CALL_HISTORY: DemoCallHistoryItem[] = [
  {
    id: 'ch-1',
    peerName: 'Demo Owner Farhan',
    peerId: 'DEMO-OWN-01',
    callType: 'video',
    direction: 'outgoing',
    duration: '04:18',
    timeLabel: 'Demo · Today 10:30 AM',
  },
  {
    id: 'ch-2',
    peerName: 'Demo Secretary Sunita',
    peerId: 'DEMO-ADM-01',
    callType: 'audio',
    direction: 'incoming',
    duration: '02:45',
    timeLabel: 'Demo · Yesterday 6:15 PM',
  },
  {
    id: 'ch-3',
    peerName: 'Demo Member Ramesh',
    peerId: 'DEMO-M001',
    callType: 'audio',
    direction: 'missed',
    duration: '00:00',
    timeLabel: 'Demo · 2 days ago',
  },
];

/**
 * ALL 25 REQUESTED FEATURES + 3 HONEST "COMING SOON" ROADMAP ITEMS.
 */
export const DEMO_FEATURES: DemoFeatureItem[] = [
  // Governance & Multi-Committee
  {
    id: 'multi_committee',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'building',
    title: {
      en: 'Multi-Committee Management',
      hi: 'मल्टी-कमिटी मैनेजमेंट',
      ur: 'ملٹی کمیٹی مینجمنٹ',
    },
    summary: {
      en: 'Every village, masjid, or society gets its own separate, private Committee ID and database.',
      hi: 'हर गांव, मस्जिद या संस्था की अलग Committee ID और पूरी तरह सुरक्षित अलग खाता व्यवस्था।',
      ur: 'ہر گاؤں، مسجد یا کمیٹی کے لیے علیحدہ Committee ID اور مکمل محفوظ الگ ڈیٹا بیس۔',
    },
  },
  {
    id: 'owner_registration',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'crown',
    title: {
      en: 'Owner Registration',
      hi: 'ओनर रजिस्ट्रेशन',
      ur: 'اونر رجسٹریشن',
    },
    summary: {
      en: 'Create your official Owner account with a unique Owner ID and full security control.',
      hi: 'यूनिक Owner ID और मजबूत सुरक्षा के साथ अपनी कमिटी के ओनर के रूप में रजिस्टर करें।',
      ur: 'منفرد Owner ID اور مکمل سیکیورٹی کنٹرول کے ساتھ اپنا اونر اکاؤنٹ بنائیں۔',
    },
  },
  {
    id: 'committee_creation',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'plus_circle',
    title: {
      en: 'Committee Creation',
      hi: 'नई कमिटी बनाना',
      ur: 'نئی کمیٹی بنانا',
    },
    summary: {
      en: 'Launch a new committee in minutes with your name, address, logo, and starting funds.',
      hi: 'अपनी कमिटी का नाम, पता, लोगो और शुरुआती फंड जोड़कर कुछ मिनटों में कमिटी शुरू करें।',
      ur: 'اپنی کمیٹی کا نام، پتہ، لوگو اور ابتدائی فنڈز کے ساتھ چند منٹوں میں کمیٹی شروع کریں۔',
    },
  },
  {
    id: 'owner_dashboard',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'layout',
    title: {
      en: 'Owner Dashboard',
      hi: 'ओनर डैशबोर्ड',
      ur: 'اونر ڈیش بورڈ',
    },
    summary: {
      en: 'See total income, total expenses, net balance, active admins, and member summary on one screen.',
      hi: 'कुल आय, कुल खर्च, बचा हुआ बैलेंस, एडमिन और सदस्यों की पूरी स्थिति एक ही स्क्रीन पर देखें।',
      ur: 'کل آمدنی، کل اخراجات، موجودہ بیلنس، ایڈمن اور ممبران کی مکمل صورتحال ایک اسکرین پر دیکھیں۔',
    },
  },
  {
    id: 'admin_management',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'shield_user',
    title: {
      en: 'Admin Management',
      hi: 'एडमिन मैनेजमेंट',
      ur: 'ایڈمن مینجمنٹ',
    },
    summary: {
      en: 'Assign Secretary/Treasurer Admins with controlled permissions and dual-approval limits.',
      hi: 'सचिव या खजांची को तय अधिकारों के साथ एडमिन बनाएं और बड़े खर्च पर डबल मंजूरी लगाएं।',
      ur: 'سیکریٹری یا خزانچی کو محدود اختیارات کے ساتھ ایڈمن مقرر کریں اور ڈبل منظوری لگائیں۔',
    },
  },
  {
    id: 'committee_settings',
    category: 'governance',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'settings',
    title: {
      en: 'Committee Settings',
      hi: 'कमिटी सेटिंग्स',
      ur: 'کمیٹی سیٹنگز',
    },
    summary: {
      en: 'Customize committee logo, address, language, monthly chanda rules, and approval limits.',
      hi: 'कमिटी का लोगो, पता, भाषा, मासिक चंदा नियम और सुरक्षा सेटिंग्स आसानी से बदलें।',
      ur: 'کمیٹی کا لوگو، پتہ، زبان، ماہانہ چندہ اصول اور سیکیورٹی سیٹنگز آسانی سے ترتیب دیں۔',
    },
  },

  // Members & Identity
  {
    id: 'member_management',
    category: 'members',
    status: 'live',
    demoTab: 'members',
    iconKey: 'users',
    title: {
      en: 'Member Management',
      hi: 'सदस्य मैनेजमेंट',
      ur: 'ممبر مینجمنٹ',
    },
    summary: {
      en: 'Add members, approve self-signups, track paid/pending dues, and manage member roles.',
      hi: 'नए सदस्य जोड़ें, ज्वाइन रिक्वेस्ट मंजूर करें और हर सदस्य का जमा व बकाया ट्रैक करें।',
      ur: 'نئے ممبران شامل کریں، درخواستیں منظور کریں اور ہر ممبر کا جمع و بقایا دیکھیں۔',
    },
  },
  {
    id: 'member_profile',
    category: 'members',
    status: 'live',
    demoTab: 'members',
    iconKey: 'id_card',
    title: {
      en: 'Member Profile',
      hi: 'सदस्य प्रोफ़ाइल',
      ur: 'ممبر پروفائل',
    },
    summary: {
      en: 'Every member has their own profile showing contact details, deposit receipts, and payment status.',
      hi: 'हर सदस्य की अलग प्रोफ़ाइल जहाँ वे अपने जमा, रसीदें और बकाया खुद देख सकते हैं।',
      ur: 'ہر ممبر کی علیحدہ پروفائل جہاں وہ اپنی ادائیگیاں، رسیدیں اور بقایا خود دیکھ سکتا ہے۔',
    },
  },
  {
    id: 'member_id_system',
    category: 'members',
    status: 'live',
    demoTab: 'members',
    iconKey: 'badge',
    title: {
      en: 'Member ID System',
      hi: 'मेंबर आईडी सिस्टम',
      ur: 'ممبر آئی ڈی سسٹم',
    },
    summary: {
      en: 'Unique Member ID (e.g. M001) for every member to log in securely and link every receipt.',
      hi: 'हर सदस्य को यूनिक Member ID मिलती है जिससे लॉगिन और हर रसीद का सटीक रिकॉर्ड रहता है।',
      ur: 'ہر ممبر کو منفرد Member ID ملتی ہے جس سے لاگ ان اور ہر رسید کا درست ریکارڈ رہتا ہے۔',
    },
  },

  // Funds & Accounting
  {
    id: 'committee_fund_mgmt',
    category: 'funds',
    status: 'live',
    demoTab: 'funds',
    iconKey: 'wallet',
    title: {
      en: 'Committee Fund Management',
      hi: 'कमिटी फंड मैनेजमेंट',
      ur: 'کمیٹی فنڈ مینجمنٹ',
    },
    summary: {
      en: 'Maintain separate virtual fund ledgers inside your committee with zero mixing of funds.',
      hi: 'अपनी कमिटी के सभी अलग-अलग फंड का साफ-सुथरा हिसाब बिना आपस में मिलाए रखें।',
      ur: 'اپنی کمیٹی کے تمام فنڈز کا علیحدہ اور شفاف حساب بغیر کسی گڑبڑ کے رکھیں۔',
    },
  },
  {
    id: 'general_fund',
    category: 'funds',
    status: 'live',
    demoTab: 'funds',
    iconKey: 'coins',
    title: {
      en: 'General Fund',
      hi: 'सामान्य फंड (General Fund)',
      ur: 'جنرل فنڈ',
    },
    summary: {
      en: 'Track regular monthly contributions, bills, salaries, and everyday committee operations.',
      hi: 'नियमित मासिक चंदा, बिजली-पानी बिल और रोजमर्रा के कमिटी खर्च का पूरा हिसाब।',
      ur: 'ماہانہ چندہ، بجلی پانی بل اور کمیٹی کے روزمرہ اخراجات کا مکمل ریکارڈ۔',
    },
  },
  {
    id: 'education_fund',
    category: 'funds',
    status: 'live',
    demoTab: 'funds',
    iconKey: 'graduation',
    title: {
      en: 'Education Fund',
      hi: 'शिक्षा फंड (Education Fund)',
      ur: 'تعلیمی فنڈ',
    },
    summary: {
      en: 'Dedicated ledger for student scholarships, books, uniforms, and school/madrasa fees.',
      hi: 'गरीब बच्चों की पढ़ाई, किताबें, फीस और छात्रवृत्ति का अलग पारदर्शी फंड।',
      ur: 'ضرورت مند طلباء کی فیس، کتابوں اور وظائف کے لیے علیحدہ شفاف فنڈ۔',
    },
  },
  {
    id: 'medical_fund',
    category: 'funds',
    status: 'live',
    demoTab: 'funds',
    iconKey: 'heart_pulse',
    title: {
      en: 'Medical Fund',
      hi: 'मेडिकल फंड (Medical Fund)',
      ur: 'میڈیکل فنڈ',
    },
    summary: {
      en: 'Dedicated support fund for hospital treatment, medicines, and emergency health relief.',
      hi: 'इलाज, दवा और अस्पताल के आपातकालीन खर्च में गांव के परिवारों की सहायता का फंड।',
      ur: 'علاج، دوا اور ہسپتال کے ہنگامی اخراجات میں خاندانوں کی مدد کا فنڈ۔',
    },
  },
  {
    id: 'marriage_fund',
    category: 'funds',
    status: 'live',
    demoTab: 'funds',
    iconKey: 'heart_handshake',
    title: {
      en: 'Marriage Fund',
      hi: 'शादी फंड (Marriage Fund)',
      ur: 'شادی فنڈ',
    },
    summary: {
      en: 'Complete Marriage Fund module with donor list, beneficiary aid tracking, and clear balance.',
      hi: 'शादी फंड के लिए दानदाताओं और सहायता पाने वाले परिवारों का अलग व पूरा रिकॉर्ड।',
      ur: 'شادی فنڈ کے لیے عطیہ دہندگان اور مدد پانے والے خاندانوں کا مکمل علیحدہ نظام۔',
    },
  },
  {
    id: 'income_expense',
    category: 'funds',
    status: 'live',
    demoTab: 'transactions',
    iconKey: 'arrow_up_down',
    title: {
      en: 'Income & Expense Management',
      hi: 'आय और खर्च मैनेजमेंट',
      ur: 'آمدنی اور اخراجات مینجمنٹ',
    },
    summary: {
      en: 'Record every rupee collected (Cash/UPI/Bank) and every expense with payee & bill photo.',
      hi: 'Cash/UPI/Bank से हर जमा और बिल फोटो के साथ हर खर्च की पूरी एंट्री दर्ज करें।',
      ur: 'نقد، UPI یا بینک سے ہر جمع اور بل کی تصویر کے ساتھ ہر خرچ کا اندراج کریں۔',
    },
  },
  {
    id: 'auto_balance',
    category: 'funds',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'calculator',
    title: {
      en: 'Automatic Balance Calculation',
      hi: 'ऑटोमैटिक बैलेंस कैलकुलेशन',
      ur: 'آٹومیٹک بیلنس کیلکولیشن',
    },
    summary: {
      en: 'Instant error-free totals for every fund and overall committee balance after every entry.',
      hi: 'हर जमा और खर्च के बाद हर फंड और कुल कमिटी बैलेंस का अपने-आप सटीक हिसाब।',
      ur: 'ہر جمع اور خرچ کے بعد ہر فنڈ اور کل کمیٹی بیلنس کا خودکار درست حساب۔',
    },
  },
  {
    id: 'deposit_history',
    category: 'funds',
    status: 'live',
    demoTab: 'transactions',
    iconKey: 'arrow_down_left',
    title: {
      en: 'Deposit History',
      hi: 'जमा राशि हिस्ट्री',
      ur: 'جمع رقم کی ہسٹری',
    },
    summary: {
      en: 'Searchable history of all deposits by date, member name, fund, method, and receipt number.',
      hi: 'तारीख, सदस्य, फंड और रसीद नंबर के अनुसार सभी जमा राशियों की पूरी सूची देखें।',
      ur: 'تاریخ، ممبر، فنڈ اور رسید نمبر کے مطابق تمام جمع رقم کا مکمل ریکارڈ دیکھیں۔',
    },
  },
  {
    id: 'expense_history',
    category: 'funds',
    status: 'live',
    demoTab: 'transactions',
    iconKey: 'arrow_up_right',
    title: {
      en: 'Expense History',
      hi: 'खर्च हिस्ट्री',
      ur: 'اخراجات کی ہسٹری',
    },
    summary: {
      en: 'Complete record of all committee expenses with payee name, fund used, and bill attachment.',
      hi: 'हर खर्च का विवरण, भुगतान पाने वाले का नाम, फंड और बिल प्रमाण के साथ पूरी हिस्ट्री।',
      ur: 'ہر خرچ کی تفصیل، وصول کنندہ کا نام، فنڈ اور بل کے ثبوت کے ساتھ مکمل ریکارڈ۔',
    },
  },
  {
    id: 'receipt_generation',
    category: 'funds',
    status: 'live',
    demoTab: 'transactions',
    iconKey: 'receipt',
    title: {
      en: 'Receipt Generation',
      hi: 'पक्की रसीद बनाना (PDF)',
      ur: 'پکی رسید بنانا (PDF)',
    },
    summary: {
      en: 'Generate official digital & printable PDF receipts immediately after any deposit.',
      hi: 'राशि जमा होते ही तुरंत पक्की डिजिटल रसीद बनाएं और PDF में डाउनलोड या शेयर करें।',
      ur: 'رقم جمع ہوتے ہی فوری پکی ڈیجیٹل رسید بنائیں اور PDF میں ڈاؤن لوڈ کریں۔',
    },
  },
  {
    id: 'pdf_excel_reports',
    category: 'funds',
    status: 'live',
    demoTab: 'reports',
    iconKey: 'file_spreadsheet',
    title: {
      en: 'PDF & Excel Reports',
      hi: 'PDF और Excel रिपोर्ट्स',
      ur: 'PDF اور Excel رپورٹس',
    },
    summary: {
      en: 'Download monthly or yearly statements for committee meetings in clean PDF & Excel formats.',
      hi: 'कमिटी की मीटिंग के लिए मासिक और वार्षिक हिसाब की PDF व Excel रिपोर्ट तुरंत निकालें।',
      ur: 'کمیٹی میٹنگ کے لیے ماہانہ اور سالانہ حساب کی PDF اور Excel رپورٹ فوری نکالیں۔',
    },
  },

  // Calling & Notifications
  {
    id: 'audio_calling',
    category: 'calling',
    status: 'live',
    demoTab: 'calling',
    iconKey: 'phone',
    title: {
      en: 'Audio Calling',
      hi: 'इंटरनेट ऑडियो कॉलिंग',
      ur: 'انٹرنیٹ آڈیو کالنگ',
    },
    summary: {
      en: 'Real internet voice calls inside your committee with Mute, Accept, Reject, and live timer.',
      hi: 'अपनी कमिटी के सदस्यों, एडमिन व ओनर से सीधे ऐप के अंदर मुफ्त इंटरनेट ऑडियो कॉल करें।',
      ur: 'اپنی کمیٹی کے ممبران، ایڈمن اور اونر سے ایپ کے اندر مفت انٹرنیٹ آڈیو کال کریں۔',
    },
  },
  {
    id: 'video_calling',
    category: 'calling',
    status: 'live',
    demoTab: 'calling',
    iconKey: 'video',
    title: {
      en: 'Video Calling',
      hi: 'इंटरनेट वीडियो कॉलिंग',
      ur: 'انٹرنیٹ ویڈیو کالنگ',
    },
    summary: {
      en: 'Face-to-face committee video calls with Front/Back camera switch, Camera Off, and Full Screen.',
      hi: 'फ्रंट/बैक कैमरा स्विच, कैमरा ऑन/ऑफ और फुल-स्क्रीन के साथ लाइव वीडियो कॉल सुविधा।',
      ur: 'فرنٹ/بیک کیمرہ سوئچ، کیمرہ آن/آف اور فل اسکرین کے ساتھ لائیو ویڈیو کال۔',
    },
  },
  {
    id: 'call_history',
    category: 'calling',
    status: 'live',
    demoTab: 'calling',
    iconKey: 'history',
    title: {
      en: 'Call History',
      hi: 'कॉल हिस्ट्री',
      ur: 'کال ہسٹری',
    },
    summary: {
      en: 'Track incoming, outgoing, and missed audio/video calls with date and call duration.',
      hi: 'इनकमिंग, आउटगोइंग और मिस्ड कॉल का समय व अवधि के साथ पूरा रिकॉर्ड।',
      ur: 'انکمنگ، آؤٹ گوئنگ اور مسڈ کالز کا وقت اور دورانیے کے ساتھ مکمل ریکارڈ۔',
    },
  },
  {
    id: 'notifications',
    category: 'calling',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'bell',
    title: {
      en: 'Notifications',
      hi: 'नोटिफिकेशन और अलर्ट',
      ur: 'نوٹیفکیشنز اور الرٹس',
    },
    summary: {
      en: 'In-app & browser alerts for payment proofs, expense approvals, member signups, and calls.',
      hi: 'पेमेंट प्रूफ, बड़े खर्च की मंजूरी, नए सदस्य और इनकमिंग कॉल के तुरंत नोटिफिकेशन।',
      ur: 'ادائیگی ثبوت، اخراجات کی منظوری، نئے ممبران اور کالز کے فوری نوٹیفکیشنز۔',
    },
  },

  // Security & Privacy
  {
    id: 'security_privacy',
    category: 'security',
    status: 'live',
    demoTab: 'dashboard',
    iconKey: 'lock',
    title: {
      en: 'Security & Privacy Features',
      hi: 'सुरक्षा और प्राइवेसी फीचर्स',
      ur: 'سیکیورٹی اور پرائیویسی فیچرز',
    },
    summary: {
      en: 'Strict cross-committee isolation, role permissions, dual-admin check, and immutable audit logs.',
      hi: 'एक कमिटी का डेटा दूसरी से पूरी तरह अलग, रोल आधारित सुरक्षा और हर बदलाव का ऑडिट लॉग।',
      ur: 'ہر کمیٹی کا ڈیٹا دوسری سے مکمل الگ، رول پر مبنی سیکیورٹی اور ہر تبدیلی کا آڈٹ لاگ۔',
    },
  },

  // Honest Coming Soon Disclosures
  {
    id: 'coming_android_push',
    category: 'coming_soon',
    status: 'coming_soon',
    iconKey: 'smartphone',
    title: {
      en: 'Lock-Screen Background Call Ringing (Android APK)',
      hi: 'ऐप बंद होने पर लॉक-स्क्रीन कॉल रिंग (Android APK)',
      ur: 'ایپ بند ہونے پر لاک اسکرین کال رنگ (Android APK)',
    },
    summary: {
      en: 'Native Android push-wake ringing when the app is completely closed is planned for a future release.',
      hi: 'ऐप पूरी तरह बंद होने पर फोन की घंटी बजने की सुविधा आगामी Android APK अपडेट में आएगी।',
      ur: 'ایپ مکمل بند ہونے پر موبائل رنگ کی سہولت آئندہ Android APK اپڈیٹ میں شامل کی جائے گی۔',
    },
  },
  {
    id: 'coming_auto_gateway',
    category: 'coming_soon',
    status: 'coming_soon',
    iconKey: 'credit_card',
    title: {
      en: 'Automated Online Payment Gateway Checkout',
      hi: 'ऑटोमैटिक ऑनलाइन पेमेंट गेटवे (Auto-Collect)',
      ur: 'آٹومیٹک آن لائن پیمنٹ گیٹ وے',
    },
    summary: {
      en: 'Direct Razorpay/UPI auto-settlement is coming soon. Currently UPI QR + UTR proof verification is live.',
      hi: 'ऑटो-कलेक्ट पेमेंट गेटवे जल्द आएगा। अभी UPI QR व रसीद/UTR सत्यापन पूरी तरह चालू है।',
      ur: 'آٹو کلکٹ پیمنٹ گیٹ وے جلد آئے گا۔ فی الحال UPI QR اور UTR تصدیق مکمل طور پر کام کر رہی ہے۔',
    },
  },
  {
    id: 'coming_sms_gateway',
    category: 'coming_soon',
    status: 'coming_soon',
    iconKey: 'message_circle',
    title: {
      en: 'Automated Bulk SMS & WhatsApp API Alerts',
      hi: 'ऑटोमैटिक बल्क SMS और WhatsApp API अलर्ट',
      ur: 'آٹومیٹک بلک SMS اور WhatsApp API الرٹس',
    },
    summary: {
      en: 'Scheduled SMS gateway delivery is coming soon. One-tap WhatsApp sharing & in-app alerts work today.',
      hi: 'ऑटो SMS गेटवे जल्द आएगा। अभी 1-क्लिक WhatsApp शेयर और इन-ऐप अलर्ट उपलब्ध हैं।',
      ur: 'آٹو SMS گیٹ وے جلد آئے گا۔ فی الحال 1-کلک WhatsApp شیئر اور ان-ایپ الرٹس دستیاب ہیں۔',
    },
  },
];

export const PREVIEW_BENEFITS: Array<{
  id: string;
  title: DemoLocalizedText;
  body: DemoLocalizedText;
}> = [
  {
    id: 'b1',
    title: {
      en: '100% Transparent Hisaab',
      hi: '100% पारदर्शी और पक्का हिसाब',
      ur: '100% شفاف اور پکا حساب',
    },
    body: {
      en: 'Every member sees committee fund totals and their own receipts—zero confusion or mistrust in meetings.',
      hi: 'हर सदस्य कमिटी के फंड का बैलेंस और अपनी रसीद देख सकता है—मीटिंग में हिसाब को लेकर कोई शक नहीं रहता।',
      ur: 'ہر ممبر کمیٹی فنڈ بیلنس اور اپنی رسید دیکھ سکتا ہے—میٹنگ میں حساب پر کوئی شک نہیں رہتا۔',
    },
  },
  {
    id: 'b2',
    title: {
      en: 'Private Space for Every Committee',
      hi: 'हर कमिटी का अलग और सुरक्षित डेटा',
      ur: 'ہر کمیٹی کا علیحدہ اور محفوظ ڈیٹا',
    },
    body: {
      en: 'One committee can never see another committee’s accounts, members, or call directory.',
      hi: 'एक कमिटी का हिसाब, सदस्य सूची या कॉलिंग दूसरी कमिटी को कभी दिखाई नहीं देती।',
      ur: 'ایک کمیٹی کا حساب، ممبران کی فہرست یا کالنگ دوسری کمیٹی کو کبھی نظر نہیں آتی۔',
    },
  },
  {
    id: 'b3',
    title: {
      en: 'Instant Receipts & Monthly Reports',
      hi: 'तुरंत रसीद और मासिक PDF/Excel रिपोर्ट',
      ur: 'فوری رسید اور ماہانہ PDF/Excel رپورٹ',
    },
    body: {
      en: 'No more lost paper registers—download clean PDF receipts and Excel statements in one tap.',
      hi: 'कागज के रजिस्टर खोने का झंझट खत्म—एक क्लिक में पक्की रसीद और मासिक रिपोर्ट डाउनलोड करें।',
      ur: 'کاغذی رجسٹر کھونے کی پریشانی ختم—ایک کلک میں پکی رسید اور ماہانہ رپورٹ ڈاؤن لوڈ کریں۔',
    },
  },
  {
    id: 'b4',
    title: {
      en: 'Built-In Committee Audio & Video Calls',
      hi: 'कमिटी के अंदर मुफ्त ऑडियो व वीडियो कॉल',
      ur: 'کمیٹی کے اندر مفت آڈیو اور ویڈیو کال',
    },
    body: {
      en: 'Members, Admins, and the Owner can talk directly inside the app without sharing personal numbers outside.',
      hi: 'सदस्य, एडमिन और ओनर बिना बाहर नंबर बांटे सीधे ऐप के अंदर सुरक्षित कॉल पर बात कर सकते हैं।',
      ur: 'ممبران، ایڈمن اور اونر براہ راست ایپ کے اندر محفوظ آڈیو اور ویڈیو کال کر سکتے ہیں۔',
    },
  },
];

export const PREVIEW_UI_COPY = {
  demoBannerTitle: {
    en: 'PUBLIC PREVIEW MODE · DEMO DATA ONLY',
    hi: 'पब्लिक प्रीव्यू मोड · केवल DEMO उदाहरण डेटा',
    ur: 'پبلک پریویو موڈ · صرف DEMO مثالی ڈیٹا',
  },
  demoBannerSub: {
    en: 'Real committee accounts, member details & Firebase records are 100% locked and hidden until you Login.',
    hi: 'असली कमिटियों का हिसाब, सदस्य विवरण और Firebase डेटा लॉगिन के बिना 100% सुरक्षित और छिपा हुआ है।',
    ur: 'اصل کمیٹیوں کا حساب، ممبران کی تفصیلات اور Firebase ڈیٹا لاگ ان کے بغیر 100% محفوظ اور پوشیدہ ہے۔',
  },
  demoGuardMessage: {
    en: 'This is Public Preview Mode (DEMO Only). Please Login or Create Your Committee to add, edit, or save real records.',
    hi: 'यह केवल Public Preview (DEMO) मोड है। असली डेटा जोड़ने, बदलने या सेव करने के लिए कृपया Login करें या अपनी नई कमिटी बनाएं।',
    ur: 'یہ صرف Public Preview (DEMO) موڈ ہے۔ اصل ڈیٹا شامل کرنے یا محفوظ کرنے کے لیے براہ کرم Login کریں یا نئی کمیٹی بنائیں۔',
  },
};
