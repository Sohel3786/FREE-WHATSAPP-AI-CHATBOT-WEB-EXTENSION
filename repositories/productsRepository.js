/**
 * productsRepository.js — Product Catalog CRUD & Inventory Repository
 * Persistent storage backed by chrome.storage.local.
 * Fully asynchronous Promise-based API.
 */

const PRODUCTS_KEY = 'wtp_products';

/** @typedef {{ id: string, name: string, price: number, currency: string, description: string, imageUrl: string, link: string, category: string, tags: string[], inStock: boolean, createdAt: string, updatedAt: string }} Product */

function uuid() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function now() { return new Date().toISOString(); }

/** Load all products from storage. Returns empty array if none stored. */
async function _load() {
  return new Promise(resolve => {
    chrome.storage.local.get(PRODUCTS_KEY, result => {
      resolve(Array.isArray(result[PRODUCTS_KEY]) ? result[PRODUCTS_KEY] : []);
    });
  });
}

/** Save products array to storage. */
async function _save(products) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [PRODUCTS_KEY]: products }, resolve);
  });
}

/** Validate a product payload — returns sanitized copy or throws. */
function _validate(payload) {
  const name = (payload.name || payload.title || '').trim();
  if (!name) {
    throw new Error('Product name is required');
  }
  const price = parseFloat(payload.price);
  if (isNaN(price) || price < 0) throw new Error('Product price must be a non-negative number');
  const stockStatus = payload.stockStatus || (payload.inStock === false ? 'out_of_stock' : 'in_stock');
  return {
    name,
    title: name,
    sku: (payload.sku || '').trim(),
    price,
    currency: (payload.currency || 'INR').trim(),
    description: (payload.description || '').trim(),
    imageUrl: (payload.imageUrl || '').trim(),
    link: (payload.link || '').trim(),
    category: (payload.category || 'General').trim(),
    tags: Array.isArray(payload.tags) ? payload.tags.map(t => String(t).trim()).filter(Boolean) : [],
    inStock: stockStatus !== 'out_of_stock',
    stockStatus,
  };
}

/** Seed default tour packages when catalog is empty. */
export const SEED_PRODUCTS = [
  { name: 'Goa Beach Package', price: 15999, currency: 'INR', description: '5 nights / 6 days. Includes flights, hotel & sightseeing.', imageUrl: '', link: '', category: 'Tour', tags: ['beach', 'goa'], inStock: true },
  { name: 'Manali Snow Adventure', price: 22500, currency: 'INR', description: '7 nights / 8 days. Shimla-Manali-Rohtang. Includes transport & stay.', imageUrl: '', link: '', category: 'Adventure', tags: ['mountains', 'manali', 'snow'], inStock: true },
  { name: 'Kerala Backwaters Cruise', price: 18750, currency: 'INR', description: '4 nights / 5 days. Houseboat stay, Alleppey backwaters, Munnar.', imageUrl: '', link: '', category: 'Tour', tags: ['kerala', 'backwaters', 'cruise'], inStock: true },
  { name: 'Rajasthan Heritage Tour', price: 28000, currency: 'INR', description: '8 nights / 9 days. Jaipur-Jodhpur-Udaipur. Desert safari included.', imageUrl: '', link: '', category: 'Heritage', tags: ['rajasthan', 'heritage', 'safari'], inStock: true },
  { name: 'Andaman Island Escape', price: 32000, currency: 'INR', description: '5 nights / 6 days. Port Blair + Havelock. Snorkeling & beach stay.', imageUrl: '', link: '', category: 'Tour', tags: ['andaman', 'island', 'snorkeling'], inStock: true },
];

/** Retrieve all products with optional filters. */
export async function getAll({ query = '', category = '', inventoryStatus = '', sortBy = 'name' } = {}) {
  let products = await _load();
  if (query) {
    const q = query.toLowerCase();
    products = products.filter(p =>
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      (p.tags || []).some(t => t.toLowerCase().includes(q))
    );
  }
  if (category) {
    products = products.filter(p => p.category.toLowerCase() === category.toLowerCase());
  }
  if (inventoryStatus === 'inStock') products = products.filter(p => p.inStock);
  if (inventoryStatus === 'outOfStock') products = products.filter(p => !p.inStock);
  if (sortBy === 'price_asc') products.sort((a, b) => a.price - b.price);
  else if (sortBy === 'price_desc') products.sort((a, b) => b.price - a.price);
  else if (sortBy === 'createdAt') products.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  else products.sort((a, b) => a.name.localeCompare(b.name));
  return products;
}

/** Retrieve product by ID. Returns null if not found. */
export async function getById(id) {
  if (!id) return null;
  const products = await _load();
  return products.find(p => p.id === id) || null;
}

/** Create a new product. Returns the created product with generated id & timestamps. */
export async function create(payload) {
  const sanitized = _validate(payload);
  const product = { id: uuid(), ...sanitized, createdAt: now(), updatedAt: now() };
  const products = await _load();
  products.push(product);
  await _save(products);
  return product;
}

/** Update an existing product. Returns updated product or throws if not found. */
export async function update(id, updates) {
  if (!id) throw new Error('Product id is required for update');
  const products = await _load();
  const idx = products.findIndex(p => p.id === id);
  if (idx === -1) throw new Error(`Product not found: ${id}`);
  const existing = products[idx];
  const merged = { ...existing, ...updates, id, createdAt: existing.createdAt, updatedAt: now() };
  const resolvedName = updates.name ?? updates.title ?? merged.name ?? merged.title;
  if (typeof resolvedName !== 'string' || !resolvedName.trim()) {
    throw new Error('Product name is required');
  }
  merged.name = resolvedName.trim();
  merged.title = resolvedName.trim();
  if (updates.stockStatus !== undefined) {
    merged.stockStatus = updates.stockStatus;
    merged.inStock = updates.stockStatus !== 'out_of_stock';
  } else if (updates.inStock !== undefined) {
    merged.inStock = !!updates.inStock;
    merged.stockStatus = merged.inStock ? (merged.stockStatus === 'out_of_stock' ? 'in_stock' : (merged.stockStatus || 'in_stock')) : 'out_of_stock';
  }
  if (merged.price !== undefined) {
    merged.price = parseFloat(merged.price);
    if (isNaN(merged.price) || merged.price < 0) throw new Error('Product price must be a non-negative number');
  }
  products[idx] = merged;
  await _save(products);
  return merged;
}

/** Delete a product by ID. Returns true if deleted, false if not found. */
export async function deleteById(id) {
  if (!id) return false;
  const products = await _load();
  const idx = products.findIndex(p => p.id === id);
  if (idx === -1) return false;
  products.splice(idx, 1);
  await _save(products);
  return true;
}

/** Seed default tour packages when catalog is empty or when force=true adds missing defaults. */
export async function seedIfEmpty(force = false) {
  const products = await _load();
  if (products.length > 0 && !force) {
    // Ensure legacy seeded items have normalized title & stockStatus fields
    let changed = false;
    const normalized = products.map(p => {
      if (!p.title || !p.stockStatus) {
        changed = true;
        return {
          ...p,
          title: p.title || p.name,
          name: p.name || p.title,
          stockStatus: p.stockStatus || (p.inStock === false ? 'out_of_stock' : 'in_stock')
        };
      }
      return p;
    });
    if (changed) await _save(normalized);
    return normalized;
  }

  const existingNames = new Set(products.map(p => (p.name || p.title || '').toLowerCase()));
  const additions = [];
  for (const p of SEED_PRODUCTS) {
    if (!existingNames.has(p.name.toLowerCase())) {
      additions.push({ id: uuid(), ..._validate(p), createdAt: now(), updatedAt: now() });
    }
  }
  if (additions.length === 0) return products;
  const merged = [...products, ...additions];
  await _save(merged);
  return merged;
}

/** Bulk import products from array or JSON string. Returns count of imported items. */
export async function importProducts(items) {
  const list = typeof items === 'string' ? JSON.parse(items) : items;
  if (!Array.isArray(list)) throw new Error('Import data must be an array of products');
  const existing = await _load();
  let count = 0;
  for (const item of list) {
    try {
      const sanitized = _validate(item);
      existing.push({ id: item.id || uuid(), ...sanitized, createdAt: item.createdAt || now(), updatedAt: now() });
      count++;
    } catch (_) {}
  }
  await _save(existing);
  return count;
}

/** Clear all products from storage. */
export async function clearAll() {
  await _save([]);
}

/** Search products by text query */
export async function search(query) {
  return getAll({ query });
}

export const bulkImport = importProducts;
