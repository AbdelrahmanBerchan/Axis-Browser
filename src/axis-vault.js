'use strict';

const fs = require('fs');
const path = require('path');

const VAULT_VERSION = 2;
/** Prefix for OS-keychain-sealed secret fields (Electron safeStorage). */
const SECRET_PREFIX = 'axisenc:v1:';

let _safeStorage = null;
try {
  _safeStorage = require('electron').safeStorage;
} catch (_) {
  _safeStorage = null;
}

let _encKnown = null;
let _encPromise = null;

/** Resolves once, using the async keychain check so the sync one is not called. */
function encryptionReady() {
  if (_encPromise) return _encPromise;
  const ss = _safeStorage;
  if (!ss) {
    _encKnown = false;
    _encPromise = Promise.resolve(false);
    return _encPromise;
  }
  if (typeof ss.isAsyncEncryptionAvailable === 'function') {
    _encPromise = Promise.resolve()
      .then(() => ss.isAsyncEncryptionAvailable())
      .then((ok) => {
        _encKnown = !!ok;
        return _encKnown;
      })
      .catch(() => {
        _encKnown = false;
        return false;
      });
    return _encPromise;
  }
  try {
    _encKnown =
      typeof ss.isEncryptionAvailable === 'function' ? !!ss.isEncryptionAvailable() : false;
  } catch (_) {
    _encKnown = false;
  }
  _encPromise = Promise.resolve(_encKnown);
  return _encPromise;
}

function encryptionAvailable() {
  if (_encKnown != null) return _encKnown;
  void encryptionReady();
  return false;
}

function isSealedSecret(value) {
  return typeof value === 'string' && value.startsWith(SECRET_PREFIX);
}

/** Encrypt a secret for disk. Refuses plaintext when OS encryption is unavailable. */
async function sealSecret(plain) {
  const s = String(plain ?? '');
  if (!s || isSealedSecret(s)) return s;
  const ready = await encryptionReady();
  if (!_safeStorage || !ready) {
    const err = new Error(
      'Cannot save secrets: this device does not provide OS encryption for Axis.'
    );
    err.code = 'AXIS_VAULT_ENCRYPTION_UNAVAILABLE';
    throw err;
  }
  if (typeof _safeStorage.encryptStringAsync === 'function') {
    const buf = await _safeStorage.encryptStringAsync(s);
    return SECRET_PREFIX + Buffer.from(buf).toString('base64');
  }
  try {
    const buf = _safeStorage.encryptString(s);
    return SECRET_PREFIX + Buffer.from(buf).toString('base64');
  } catch (e) {
    const err = new Error(
      'Cannot save secrets: OS encryption failed.'
    );
    err.code = 'AXIS_VAULT_ENCRYPTION_UNAVAILABLE';
    throw err;
  }
}

/** Decrypt a secret from disk. Returns '' if ciphertext cannot be opened. */
async function openSecret(stored) {
  const s = String(stored ?? '');
  if (!s) return '';
  if (!isSealedSecret(s)) return s;
  const ready = await encryptionReady();
  if (!_safeStorage || !ready) return '';
  try {
    const buf = Buffer.from(s.slice(SECRET_PREFIX.length), 'base64');
    if (typeof _safeStorage.decryptStringAsync === 'function') {
      return await _safeStorage.decryptStringAsync(buf);
    }
    return _safeStorage.decryptString(buf);
  } catch (_) {
    return '';
  }
}

function vaultFilePathForProfile(app, profileId) {
  const id = String(profileId || 'personal')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48) || 'personal';
  if (id === 'personal') {
    return path.join(app.getPath('userData'), 'axis-vault-v2.json');
  }
  return path.join(app.getPath('userData'), `axis-vault-v2-${id}.json`);
}

function emptyVaultPayload() {
  return { version: VAULT_VERSION, logins: [], cards: [], addresses: [] };
}

function formatAddressSummary(addr) {
  if (!addr || typeof addr !== 'object') return '';
  const parts = [];
  const line1 = String(addr.addressLine1 || '').trim();
  const city = String(addr.city || '').trim();
  const state = String(addr.state || '').trim();
  const postal = String(addr.postalCode || '').trim();
  if (line1) parts.push(line1);
  const cityLine = [city, state].filter(Boolean).join(', ');
  const tail = [cityLine, postal].filter(Boolean).join(' ');
  if (tail) parts.push(tail);
  return parts.join(', ');
}

function normalizeVaultOrigin(raw) {
  if (raw == null || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).origin;
  } catch (_) {
    return null;
  }
}

function hostKey(hostname) {
  if (!hostname || typeof hostname !== 'string') return '';
  return hostname.replace(/^www\./i, '').toLowerCase();
}

/**
 * Multi-part public suffixes where the eTLD+1 needs three+ labels
 * (prevents evil.github.io matching victim.github.io via naive last-two-labels).
 */
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'co.kr',
  'com.br',
  'com.mx',
  'com.tr',
  'co.in',
  'com.sg',
  'github.io',
  'herokuapp.com',
  'netlify.app',
  'vercel.app',
  'pages.dev',
  'web.app',
  'firebaseapp.com',
  'azurewebsites.net',
  'cloudfront.net'
]);

/** Registrable domain (approx eTLD+1) for autofill origin binding. */
function registrableDomain(hostname) {
  const h = hostKey(hostname);
  if (!h || h.includes(':')) return h; // IPs / empty
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 1) return h;
  for (let i = 0; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join('.');
    if (MULTI_PART_PUBLIC_SUFFIXES.has(suffix)) {
      if (i === 0) return h;
      return parts.slice(Math.max(0, i - 1)).join('.');
    }
  }
  return parts.slice(-2).join('.');
}

/**
 * Site match for password autofill.
 * Same host (www-normalized), or page is a subdomain of the saved host /
 * same registrable domain with related host relationship - never sibling
 * hosts under a shared public suffix (e.g. a.github.io vs b.github.io).
 */
function originsMatch(pageOrigin, savedOrigin) {
  if (!pageOrigin || !savedOrigin) return false;
  if (pageOrigin === savedOrigin) return true;
  try {
    const p = new URL(pageOrigin);
    const s = new URL(savedOrigin);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return false;
    if (s.protocol !== 'http:' && s.protocol !== 'https:') return false;
    const ph = hostKey(p.hostname);
    const sh = hostKey(s.hostname);
    if (!ph || !sh) return false;
    if (ph === sh) return true;
    const pr = registrableDomain(ph);
    const sr = registrableDomain(sh);
    if (!pr || !sr || pr !== sr) return false;
    // Related hosts on the same registrable domain only (not sibling tenants).
    return ph.endsWith('.' + sh) || sh.endsWith('.' + ph);
  } catch (_) {}
  return false;
}

function maskCardNumber(num) {
  const digits = String(num || '').replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `•••• ${digits.slice(-4)}`;
}

/** Short non-secret hint for suggestion lists (never reveals password characters). */
function passwordHint(password) {
  const p = String(password || '');
  if (!p) return '';
  return '•'.repeat(Math.min(12, Math.max(4, p.length)));
}

function newId() {
  return require('crypto').randomUUID();
}

function createAxisVault(app, _store, profileId = 'personal') {
  const vaultProfileId = profileId;
  /** @type {{ logins: object[], cards: object[], addresses: object[] } | null} */
  let vaultData = null;

  function vaultFilePath() {
    return vaultFilePathForProfile(app, vaultProfileId);
  }

  function ensureLoaded() {
    if (vaultData) return vaultData;
    const fp = vaultFilePath();
    try {
      if (fs.existsSync(fp)) {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
        vaultData = {
          version: VAULT_VERSION,
          logins: Array.isArray(parsed.logins) ? parsed.logins : [],
          cards: Array.isArray(parsed.cards) ? parsed.cards : [],
          addresses: Array.isArray(parsed.addresses) ? parsed.addresses : []
        };
        return vaultData;
      }
    } catch (_) {}
    vaultData = emptyVaultPayload();
    return vaultData;
  }

  async function persist() {
    const data = ensureLoaded();
    // Lazy-migrate plaintext secrets to sealed form when the OS keychain is available.
    // Never rewrite a vault file that still contains plaintext secrets if encryption is down.
    if (await encryptionReady()) {
      for (const row of data.logins) {
        if (row && row.password && !isSealedSecret(row.password)) {
          row.password = await sealSecret(row.password);
        }
      }
      for (const row of data.cards) {
        if (!row) continue;
        if (row.number && !isSealedSecret(row.number)) row.number = await sealSecret(row.number);
        if (row.cvv && !isSealedSecret(row.cvv)) row.cvv = await sealSecret(row.cvv);
      }
    } else {
      const hasPlain =
        data.logins.some((row) => row && row.password && !isSealedSecret(row.password)) ||
        data.cards.some(
          (row) =>
            row &&
            ((row.number && !isSealedSecret(row.number)) ||
              (row.cvv && !isSealedSecret(row.cvv)))
        );
      if (hasPlain) {
        const err = new Error(
          'Cannot update the password vault: OS encryption is unavailable and plaintext secrets would be written.'
        );
        err.code = 'AXIS_VAULT_ENCRYPTION_UNAVAILABLE';
        throw err;
      }
    }
    const fp = vaultFilePath();
    fs.writeFileSync(fp, JSON.stringify(data), { mode: 0o600 });
  }

  function isConfigured() {
    ensureLoaded();
    return true;
  }

  function isUnlocked() {
    return true;
  }

  async function secretsEncryptedAtRest() {
    return encryptionReady();
  }

  function listLogins() {
    const data = ensureLoaded();
    return data.logins.map((e) => ({
      id: e.id,
      origin: e.origin,
      username: e.username || '',
      title: e.title || '',
      updatedAt: e.updatedAt || e.createdAt || 0
    }));
  }

  async function getLogin(id) {
    const data = ensureLoaded();
    const entry = data.logins.find((e) => e.id === id);
    if (!entry) throw new Error('Login not found');
    return {
      ...entry,
      password: await openSecret(entry.password)
    };
  }

  async function saveLogin(entry) {
    const data = ensureLoaded();
    const origin = normalizeVaultOrigin(entry.origin);
    if (!origin) throw new Error('Invalid site URL');
    const username = String(entry.username || '').trim();
    if (!username) throw new Error('Username is required');
    const now = Date.now();
    let row = entry.id ? data.logins.find((e) => e.id === entry.id) : null;
    let password = String(entry.password || '');
    if (!password) {
      if (!row) throw new Error('Password is required');
      password = await openSecret(row.password);
    }
    const sealed = await sealSecret(password);
    if (row) {
      row.origin = origin;
      row.username = username;
      row.password = sealed;
      row.title = String(entry.title || '').trim();
      row.notes = String(entry.notes || '').trim();
      row.updatedAt = now;
    } else {
      let autoTitle = String(entry.title || '').trim();
      if (!autoTitle) {
        try {
          autoTitle = new URL(origin).hostname.replace(/^www\./i, '');
        } catch (_) {
          autoTitle = '';
        }
      }
      row = {
        id: newId(),
        origin,
        username,
        password: sealed,
        title: autoTitle,
        notes: String(entry.notes || '').trim(),
        createdAt: now,
        updatedAt: now
      };
      data.logins.push(row);
    }
    await persist();
    return { id: row.id, origin: row.origin, username: row.username, title: row.title, updatedAt: row.updatedAt };
  }

  async function deleteLogin(id) {
    const data = ensureLoaded();
    const before = data.logins.length;
    data.logins = data.logins.filter((e) => e.id !== id);
    if (data.logins.length === before) throw new Error('Login not found');
    await persist();
    return true;
  }

  function maskCardNumber(num) {
    const digits = String(num || '').replace(/\D/g, '');
    if (digits.length < 4) return '••••';
    return `•••• ${digits.slice(-4)}`;
  }

  async function listCards() {
    const data = ensureLoaded();
    const out = [];
    for (const c of data.cards) {
      const number = await openSecret(c.number);
      out.push({
        id: c.id,
        label: c.label || '',
        cardholder: c.cardholder || '',
        last4: String(number || '').replace(/\D/g, '').slice(-4),
        masked: maskCardNumber(number),
        expMonth: c.expMonth || '',
        expYear: c.expYear || '',
        updatedAt: c.updatedAt || c.createdAt || 0
      });
    }
    return out;
  }

  async function getCard(id) {
    const data = ensureLoaded();
    const card = data.cards.find((c) => c.id === id);
    if (!card) throw new Error('Card not found');
    return {
      ...card,
      number: await openSecret(card.number),
      cvv: await openSecret(card.cvv)
    };
  }

  async function saveCard(entry) {
    const data = ensureLoaded();
    const now = Date.now();
    let row = entry.id ? data.cards.find((c) => c.id === entry.id) : null;
    let number = String(entry.number || '').replace(/\s/g, '');
    if (!number && row) number = await openSecret(row.number);
    if (!/^\d{13,19}$/.test(number)) throw new Error('Enter a valid card number');
    const cardholder = String(entry.cardholder || '').trim();
    if (!cardholder) throw new Error('Cardholder name is required');
    const expMonth = String(entry.expMonth || '').padStart(2, '0');
    const expYear = String(entry.expYear || '').trim();
    if (!expMonth || !expYear) throw new Error('Expiration is required');
    let cvv = String(entry.cvv || '').trim();
    if (!cvv && row) cvv = await openSecret(row.cvv);
    const sealedNumber = await sealSecret(number);
    const sealedCvv = await sealSecret(cvv);
    if (!row) {
      // Upsert by PAN so "Save card" never creates duplicates of the same number.
      for (const c of data.cards) {
        try {
          if ((await openSecret(c.number)) === number) {
            row = c;
            break;
          }
        } catch (_) {}
      }
    }
    if (row) {
      row.label = String(entry.label || row.label || '').trim();
      row.cardholder = cardholder;
      row.number = sealedNumber;
      row.expMonth = expMonth;
      row.expYear = expYear;
      row.cvv = sealedCvv;
      row.billingZip = String(entry.billingZip || row.billingZip || '').trim();
      row.updatedAt = now;
    } else {
      row = {
        id: newId(),
        label: String(entry.label || '').trim(),
        cardholder,
        number: sealedNumber,
        expMonth,
        expYear,
        cvv: sealedCvv,
        billingZip: String(entry.billingZip || '').trim(),
        createdAt: now,
        updatedAt: now
      };
      data.cards.push(row);
    }
    await persist();
    return { id: row.id, masked: maskCardNumber(number), label: row.label };
  }

  async function deleteCard(id) {
    const data = ensureLoaded();
    const before = data.cards.length;
    data.cards = data.cards.filter((c) => c.id !== id);
    if (data.cards.length === before) throw new Error('Card not found');
    await persist();
    return true;
  }

  function listAddresses() {
    const data = ensureLoaded();
    return data.addresses.map((a) => ({
      id: a.id,
      label: a.label || '',
      fullName: a.fullName || '',
      summary: formatAddressSummary(a),
      city: a.city || '',
      updatedAt: a.updatedAt || a.createdAt || 0
    }));
  }

  function getAddress(id) {
    const data = ensureLoaded();
    const row = data.addresses.find((a) => a.id === id);
    if (!row) throw new Error('Address not found');
    return { ...row };
  }

  function normalizeAddressEntry(entry, existing = null) {
    const fullName = String(entry.fullName || existing?.fullName || '').trim();
    const organization = String(entry.organization || existing?.organization || '').trim();
    const addressLine1 = String(entry.addressLine1 || existing?.addressLine1 || '').trim();
    const city = String(entry.city || existing?.city || '').trim();
    const postalCode = String(entry.postalCode || existing?.postalCode || '').trim();
    if (!fullName && !organization) throw new Error('Full name is required');
    if (!addressLine1) throw new Error('Street address is required');
    if (!city && !postalCode) throw new Error('City or ZIP / postal code is required');
    return {
      label: String(entry.label || existing?.label || '').trim(),
      fullName: fullName || organization,
      organization,
      addressLine1,
      addressLine2: String(entry.addressLine2 || existing?.addressLine2 || '').trim(),
      city,
      state: String(entry.state || existing?.state || '').trim(),
      postalCode,
      country: String(entry.country || existing?.country || '').trim(),
      phone: String(entry.phone || existing?.phone || '').trim(),
      email: String(entry.email || existing?.email || '').trim()
    };
  }

  function addressesMatch(a, b) {
    if (!a || !b) return false;
    const norm = (s) => String(s || '').trim().toLowerCase();
    return (
      norm(a.fullName) === norm(b.fullName) &&
      norm(a.addressLine1) === norm(b.addressLine1) &&
      norm(a.postalCode) === norm(b.postalCode)
    );
  }

  async function saveAddress(entry) {
    const data = ensureLoaded();
    const now = Date.now();
    let row = entry.id ? data.addresses.find((a) => a.id === entry.id) : null;
    const normalized = normalizeAddressEntry(entry, row);
    if (!row) {
      row = data.addresses.find((a) => addressesMatch(a, normalized)) || null;
    }
    if (row) {
      Object.assign(row, normalized, { updatedAt: now });
    } else {
      row = {
        id: newId(),
        ...normalized,
        createdAt: now,
        updatedAt: now
      };
      data.addresses.push(row);
    }
    await persist();
    return { id: row.id, label: row.label, summary: formatAddressSummary(row) };
  }

  async function deleteAddress(id) {
    const data = ensureLoaded();
    const before = data.addresses.length;
    data.addresses = data.addresses.filter((a) => a.id !== id);
    if (data.addresses.length === before) throw new Error('Address not found');
    await persist();
    return true;
  }

  function matchAddresses() {
    const data = ensureLoaded();
    return data.addresses.map((a) => ({
      id: a.id,
      label: a.label || '',
      fullName: a.fullName,
      organization: a.organization || '',
      addressLine1: a.addressLine1,
      addressLine2: a.addressLine2 || '',
      city: a.city,
      state: a.state || '',
      postalCode: a.postalCode,
      country: a.country || '',
      phone: a.phone || '',
      email: a.email || '',
      summary: formatAddressSummary(a)
    }));
  }

  function shouldOfferAddressSave(entry) {
    const data = ensureLoaded();
    try {
      const normalized = normalizeAddressEntry(entry);
      if (data.addresses.some((a) => addressesMatch(a, normalized))) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  async function matchLogins(pageOrigin, usernameHint, pageUrl) {
    const data = ensureLoaded();
    const hint = usernameHint ? String(usernameHint).trim().toLowerCase() : '';
    void pageUrl;
    const forSite = data.logins.filter((e) => originsMatch(pageOrigin, e.origin));
    // Always return every login for the site. A typed username only ranks matches
    // higher - it must not hide other accounts for the same site.
    const ranked = forSite
      .map((e) => {
        const username = String(e.username || '');
        const lower = username.toLowerCase();
        let score = 0;
        if (hint) {
          if (lower === hint) score = 3;
          else if (lower.startsWith(hint)) score = 2;
          else if (lower.includes(hint)) score = 1;
        }
        return {
          entry: e,
          score,
          updatedAt: Number(e.updatedAt || e.createdAt || 0)
        };
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.updatedAt - a.updatedAt;
      });
    const out = [];
    for (const { entry: e } of ranked) {
      out.push({
        id: e.id,
        origin: e.origin,
        username: e.username,
        password: await openSecret(e.password),
        title: e.title || '',
        updatedAt: e.updatedAt || e.createdAt || 0
      });
    }
    return out;
  }

  async function matchCards() {
    const data = ensureLoaded();
    const out = [];
    for (const c of data.cards) {
      const number = await openSecret(c.number);
      out.push({
        id: c.id,
        label: c.label || '',
        cardholder: c.cardholder,
        number,
        expMonth: c.expMonth,
        expYear: c.expYear,
        cvv: await openSecret(c.cvv),
        billingZip: c.billingZip || '',
        masked: maskCardNumber(number)
      });
    }
    return out;
  }

  async function shouldOfferCardSave(entry) {
    const data = ensureLoaded();
    const number = String(entry.number || '').replace(/\D/g, '');
    if (!/^\d{13,19}$/.test(number)) return false;
    const expMonth = String(entry.expMonth || '').padStart(2, '0');
    const expYear = String(entry.expYear || '').trim();
    for (const c of data.cards) {
      try {
        if (
          (await openSecret(c.number)) === number &&
          String(c.expMonth || '').padStart(2, '0') === expMonth &&
          String(c.expYear || '').trim() === expYear
        ) {
          return false;
        }
      } catch (_) {}
    }
    return true;
  }

  async function shouldOfferLoginSave({ origin, username, password }) {
    const data = ensureLoaded();
    const o = normalizeVaultOrigin(origin);
    if (!o) return false;
    const u = String(username || '').trim();
    const p = String(password || '');
    if (!u || !p) return false;
    const onSite = data.logins.filter((e) => originsMatch(o, e.origin));
    if (!onSite.length) return true;
    for (const e of onSite) {
      if (e.username === u && (await openSecret(e.password)) === p) return false;
    }
    return true;
  }

  async function captureLogin({ origin, username, password, title }) {
    const data = ensureLoaded();
    const o = normalizeVaultOrigin(origin);
    if (!o) throw new Error('Invalid origin');
    const u = String(username || '').trim();
    const p = String(password || '');
    if (!u || !p) throw new Error('Missing credentials');
    let exact = null;
    for (const e of data.logins) {
      if (originsMatch(o, e.origin) && e.username === u && (await openSecret(e.password)) === p) {
        exact = e;
        break;
      }
    }
    if (exact) {
      return { id: exact.id, updated: false };
    }
    const now = Date.now();
    let autoTitle = String(title || '').trim();
    if (!autoTitle) {
      try {
        autoTitle = new URL(o).hostname.replace(/^www\./i, '');
      } catch (_) {
        autoTitle = '';
      }
    }
    const row = {
      id: newId(),
      origin: o,
      username: u,
      password: await sealSecret(p),
      title: autoTitle,
      notes: '',
      createdAt: now,
      updatedAt: now
    };
    data.logins.push(row);
    await persist();
    return { id: row.id, updated: false };
  }

  async function flushUnlocked() {
    await persist();
  }

  return {
    vaultFilePath,
    profileId: vaultProfileId,
    ensureLoaded,
    isConfigured,
    isUnlocked,
    listLogins,
    getLogin,
    saveLogin,
    deleteLogin,
    listCards,
    getCard,
    saveCard,
    deleteCard,
    listAddresses,
    getAddress,
    saveAddress,
    deleteAddress,
    matchAddresses,
    shouldOfferAddressSave,
    shouldOfferCardSave,
    matchLogins,
    matchCards,
    shouldOfferLoginSave,
    captureLogin,
    flushUnlocked,
    secretsEncryptedAtRest,
    normalizeVaultOrigin,
    originsMatch,
    passwordHint,
    maskCardNumber
  };
}

module.exports = {
  createAxisVault,
  formatAddressSummary,
  originsMatch,
  hostKey,
  registrableDomain,
  passwordHint,
  sealSecret,
  openSecret,
  isSealedSecret,
  encryptionAvailable,
  encryptionReady,
  SECRET_PREFIX
};
