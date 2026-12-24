import { FieldSource } from './categories';

export interface CleanedMerchantResult {
  description: string;
  source: FieldSource;
}

const KNOWN_MERCHANT_ALIASES: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /^amzn\s*mktp\s*us\b/i, name: 'Amazon' },
  { pattern: /^amazon\.com\b/i, name: 'Amazon' },
  { pattern: /^amazon\s+marketplace\b/i, name: 'Amazon' },
];

const PROCESSOR_PREFIX_PATTERNS: RegExp[] = [
  /^tst\*\s*/i,
  /^sq\s*\*\s*/i,
  /^sp\s+/i,
  /^paypal\s*\*\s*/i,
  /^stripe\s*\*\s*/i,
  /^toast\s*\*\s*/i,
  /^dd\s*\*\s*/i,
  /^doordash\s*\*\s*/i,
  /^uber\s*\*\s*/i,
  /^pos\s+debit\s+/i,
  /^checkcard\s+\d*\s*/i,
  /^debit\s+card\s+purchase\s+/i,
  /^ach\s+(?:debit|credit)\s+/i,
];

const PRESERVED_ACRONYMS = new Set([
  'NYC',
  'ATM',
  'CVS',
  'UPS',
  'USPS',
  'MTA',
  'LLC',
  'USA',
  'BP',
  'H&M',
  'AMC',
  'IBM',
  'NYU',
]);

const US_STATE_CODES = new Set([
  'AL',
  'AK',
  'AZ',
  'AR',
  'CA',
  'CO',
  'CT',
  'DE',
  'FL',
  'GA',
  'HI',
  'ID',
  'IL',
  'IN',
  'IA',
  'KS',
  'KY',
  'LA',
  'ME',
  'MD',
  'MA',
  'MI',
  'MN',
  'MS',
  'MO',
  'MT',
  'NE',
  'NV',
  'NH',
  'NJ',
  'NM',
  'NY',
  'NC',
  'ND',
  'OH',
  'OK',
  'OR',
  'PA',
  'RI',
  'SC',
  'SD',
  'TN',
  'TX',
  'UT',
  'VT',
  'VA',
  'WA',
  'WV',
  'WI',
  'WY',
  'DC',
]);

const TRAILING_LOCATION_TOKENS = new Set(['LIC', 'BK', 'BKLYN', 'NYC', 'LA', 'SF', 'CHI']);

function toDisplayTitleCase(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const upper = word.toUpperCase();
      if (PRESERVED_ACRONYMS.has(upper)) {
        return upper;
      }
      if (/^[A-Z0-9&'.-]+$/.test(word) && word.length > 1) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function stripTrailingLocationAndCodes(text: string): string {
  let cleaned = text
    // Strip trailing order/reference codes after '*' (e.g. "MERCHANT*2K9X1AB")
    .replace(/\*[A-Za-z0-9-]+$/g, '')
    // Strip trailing store/terminal numbers (e.g. "#1234", "STORE 402")
    .replace(/\s+#\d+\b.*$/g, '')
    .replace(/\s+\d{3,}$/g, '')
    .trim();

  const words = cleaned.split(/\s+/).filter(Boolean);
  // Strip trailing 2-letter US state code when preceded by merchant name
  if (words.length >= 2 && US_STATE_CODES.has(words[words.length - 1].toUpperCase())) {
    words.pop();
    // Also strip common trailing neighborhood/city abbreviation before state (e.g. "NOMANS LIC NY")
    if (words.length >= 2 && TRAILING_LOCATION_TOKENS.has(words[words.length - 1].toUpperCase())) {
      words.pop();
    }
  }

  cleaned = words.join(' ').trim();
  return cleaned;
}

export function cleanMerchantDescription(
  rawDescription?: string | null,
  plaidMerchantName?: string | null
): CleanedMerchantResult {
  const raw = typeof rawDescription === 'string' ? rawDescription.trim() : '';
  const plaidMerchant = typeof plaidMerchantName === 'string' ? plaidMerchantName.trim() : '';

  const base = plaidMerchant || raw;
  if (!base) {
    return { description: 'Transaction', source: 'plaid' };
  }

  for (const alias of KNOWN_MERCHANT_ALIASES) {
    if (alias.pattern.test(base) || (raw && alias.pattern.test(raw))) {
      return { description: alias.name, source: 'rule' };
    }
  }

  let candidate = base;
  let transformed = false;

  for (const prefixPattern of PROCESSOR_PREFIX_PATTERNS) {
    if (prefixPattern.test(candidate)) {
      candidate = candidate.replace(prefixPattern, '');
      transformed = true;
    }
  }

  const stripped = stripTrailingLocationAndCodes(candidate);
  if (stripped && stripped !== candidate) {
    candidate = stripped;
    transformed = true;
  }

  // Normalize all-caps bank strings to readable Title Case
  const isAllCaps = candidate === candidate.toUpperCase() && /[A-Z]/.test(candidate);
  if (isAllCaps || transformed) {
    const formatted = toDisplayTitleCase(candidate);
    if (formatted !== base) {
      transformed = true;
    }
    candidate = formatted;
  }

  candidate = candidate.replace(/\s+/g, ' ').trim();
  if (!candidate) {
    return { description: base, source: 'plaid' };
  }

  return {
    description: candidate,
    source: transformed ? 'rule' : 'plaid',
  };
}
