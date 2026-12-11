/**
 * chatFormatter.js — WhatsApp Markdown Chat Card Formatter
 * Formats product data into WhatsApp-compatible bold/emoji markdown cards.
 */

/**
 * Format a product into a WhatsApp chat card.
 * @param {Object} product
 * @returns {string}
 */
export function formatProductForChat(product) {
  if (!product || typeof product !== 'object') {
    throw new Error('formatProductForChat requires a product object');
  }

  const lines = [];

  // Title
  const name = (product.name || product.title || '').trim();
  if (name) lines.push(`*${name}*`);

  // Price
  const price = parseFloat(product.price);
  if (!isNaN(price)) {
    const currency = (product.currency || 'INR').trim();
    const formatted = price.toLocaleString('en-IN', {
      minimumFractionDigits: price % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
    const currDisplay = (currency === 'INR' || currency === '₹') ? '₹' : `${currency} `;
    lines.push(`💰 *Price:* ${currDisplay}${formatted}`);
  }

  // Description
  const desc = (product.description || '').trim();
  if (desc) lines.push(`📋 ${desc}`);

  // Category
  const category = (product.category || '').trim();
  if (category && category !== 'General') lines.push(`🏷️ *Category:* ${category}`);

  // Tags
  const tags = Array.isArray(product.tags) ? product.tags.filter(Boolean) : [];
  if (tags.length > 0) lines.push(`🔖 ${tags.map(t => `#${t}`).join(' ')}`);

  // Image
  const imageUrl = (product.imageUrl || '').trim();
  if (imageUrl) lines.push(`🖼️ ${imageUrl}`);

  // Link
  const link = (product.link || '').trim();
  if (link) lines.push(`🔗 ${link}`);

  // Stock status
  if (product.stockStatus === 'low_stock') {
    lines.push(`⚠️ _Low Stock — Inquire / Book now!_`);
  } else if (product.inStock === false || product.stockStatus === 'out_of_stock') {
    lines.push(`⚠️ _Currently out of stock_`);
  } else {
    lines.push(`✅ _In stock — Inquire / Book now!_`);
  }

  return lines.join('\n');
}

/**
 * Compact mini-card for quick reference.
 * @param {Object} product
 * @returns {string}
 */
export function formatProductMini(product) {
  if (!product) return '';
  const price = parseFloat(product.price);
  const formatted = !isNaN(price) ? ` — ${product.currency || 'INR'} ${price.toLocaleString('en-IN')}` : '';
  return `*${(product.name || '').trim()}*${formatted}`;
}
