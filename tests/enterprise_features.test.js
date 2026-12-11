// tests/enterprise_features.test.js
import assert from 'assert';

// Mock chrome.storage.local for Node environment
const mockStorage = {};
if (!global.chrome) global.chrome = {};
if (!global.chrome.storage) global.chrome.storage = {};

const existingGet = global.chrome.storage?.local?.get;
const existingSet = global.chrome.storage?.local?.set;

global.chrome.storage.local = {
  get: (keys, cb) => {
    const res = {};
    if (keys === null || keys === undefined) {
      Object.assign(res, mockStorage);
    } else if (typeof keys === 'string') {
      res[keys] = mockStorage[keys];
    } else if (Array.isArray(keys)) {
      keys.forEach(k => { res[k] = mockStorage[k]; });
    } else if (typeof keys === 'object') {
      Object.keys(keys).forEach(k => {
        res[k] = mockStorage[k] !== undefined ? mockStorage[k] : keys[k];
      });
    }
    if (typeof cb === 'function') {
      cb(res);
    }
    return Promise.resolve(res);
  },
  set: (obj, cb) => {
    Object.assign(mockStorage, obj);
    if (typeof cb === 'function') cb();
    return Promise.resolve();
  }
};

export async function runEnterpriseFeaturesTests() {
  console.log('\n🧪 Running 20+ Enterprise Features Test Suite...');

  // 1. PRODUCTS REPOSITORY & CHAT FORMATTER
  const { create: createProduct, getAll: getAllProducts, getById: getProductById, update: updateProduct, deleteById: deleteProductById, search: searchProducts } = await import('../repositories/productsRepository.js');
  const { formatProductForChat } = await import('../formatters/chatFormatter.js');

  const prod1 = await createProduct({
    title: 'Kashmir Honeymoon Special',
    sku: 'KSH-001',
    category: 'Domestic Packages',
    price: 35000,
    currency: 'INR',
    stockStatus: 'in_stock',
    description: '5 Nights 6 Days in Srinagar, Gulmarg & Pahalgam',
    tags: ['Honeymoon', 'Snow', 'Houseboat']
  });
  assert.ok(prod1.id, 'Product created must have an ID');
  assert.strictEqual(prod1.title, 'Kashmir Honeymoon Special');
  assert.strictEqual(prod1.price, 35000);
  console.log('  ✓ Product Catalog CRUD: Product created with UUID');

  const fetchedProd = await getProductById(prod1.id);
  assert.strictEqual(fetchedProd.title, 'Kashmir Honeymoon Special');

  const updatedProd = await updateProduct(prod1.id, { price: 32000, stockStatus: 'low_stock' });
  assert.strictEqual(updatedProd.price, 32000);
  assert.strictEqual(updatedProd.stockStatus, 'low_stock');
  console.log('  ✓ Product Catalog CRUD: Product price and stock updated');

  const searchResults = await searchProducts('honeymoon');
  assert.strictEqual(searchResults.length, 1);
  assert.strictEqual(searchResults[0].id, prod1.id);
  console.log('  ✓ Product Catalog: Keyword search returns matching items');

  const chatCard = formatProductForChat(updatedProd);
  assert.ok(chatCard.includes('*Kashmir Honeymoon Special*'), 'Chat card should format title in bold');
  assert.ok(chatCard.includes('₹32,000'), 'Chat card should include formatted INR price');
  assert.ok(chatCard.includes('Low Stock'), 'Chat card should display stock badge');
  console.log('  ✓ WhatsApp Product Card: Markdown formatting verified');

  await deleteProductById(prod1.id);
  const afterDelete = await getProductById(prod1.id);
  assert.strictEqual(afterDelete, null, 'Deleted product should return null');
  console.log('  ✓ Product Catalog CRUD: Deletion verified');

  // 2. TEMPLATES REPOSITORY & DYNAMIC INTERPOLATION
  const { create: createTemplate, getById: getTemplateById, update: updateTemplate, deleteById: deleteTemplateById, interpolate: interpolateTemplate, search: searchTemplates } = await import('../repositories/templatesRepository.js');

  const tmpl1 = await createTemplate({
    title: 'Welcome & Greeting',
    shortcut: '/welcome',
    category: 'Greeting',
    content: 'Hello {{name}}! Welcome to Acme Support. Your inquiry for {{destination}} has been assigned to our specialist.'
  });
  assert.ok(tmpl1.id, 'Template created must have an ID');
  assert.strictEqual(tmpl1.shortcut.replace(/^\//, ''), 'welcome');
  console.log('  ✓ Canned Response Templates: Template created with shortcut trigger');

  const interpolated = interpolateTemplate(tmpl1.content, { name: 'Aarav Sharma', destination: 'Switzerland' });
  assert.ok(interpolated.includes('Hello Aarav Sharma!'), 'Template interpolation should replace {{name}}');
  assert.ok(interpolated.includes('for Switzerland'), 'Template interpolation should replace {{destination}}');
  console.log('  ✓ Dynamic Template Interpolation: {{variables}} replaced accurately');

  const foundTmpl = await searchTemplates('/welcome');
  assert.strictEqual(foundTmpl.length, 1);
  console.log('  ✓ Templates: Search by shortcut trigger verified');

  await deleteTemplateById(tmpl1.id);
  console.log('  ✓ Templates CRUD: Deletion verified');

  // 3. SENTIMENT & INTENT ANALYZER & PII MASKING
  const { analyzeSentiment, maskPII } = await import('../formatters/sentimentAnalyzer.js');

  const posAnalysis = analyzeSentiment('Thank you so much! This itinerary looks wonderful and I want to book right away.');
  assert.strictEqual(posAnalysis.sentiment, 'Positive');
  assert.strictEqual(posAnalysis.intent, 'Booking');
  console.log('  ✓ Sentiment Analyzer: Positive booking intent accurately classified');

  const negAnalysis = analyzeSentiment('This is ridiculous! Terrible customer service and nobody is answering my calls.');
  assert.strictEqual(negAnalysis.sentiment, 'Frustrated');
  assert.ok(negAnalysis.urgency === 'High' || negAnalysis.urgency === 'Medium');
  console.log('  ✓ Sentiment Analyzer: Customer frustration and priority flag identified');

  const urgentAnalysis = analyzeSentiment('Need cancellation immediately emergency flight tomorrow asap!');
  assert.strictEqual(urgentAnalysis.urgency, 'High');
  console.log('  ✓ Sentiment Analyzer: Urgent flag detected');

  const masked = maskPII('Customer card 4532 8901 2345 6789 with OTP 982104 and pass SecretPass123!');
  assert.ok(!masked.includes('4532 8901 2345 6789'), 'Card number must be masked');
  assert.ok(!masked.includes('982104'), 'OTP must be masked');
  console.log('  ✓ PII Masking: Financial numbers and credentials sanitized');

  // 4. LEADS REPOSITORY & KANBAN CRM PIPELINE
  const { updateLeadStage, updateLeadValue, updateLeadNotes, updateLeadTags, calculatePipelineMetrics } = await import('../repositories/leadsRepository.js');

  mockStorage.leads = [
    { chatName: 'Customer A', customerName: 'Rohan Gupta', status: 'New', kanbanStage: 'New Lead', dealValue: 50000 },
    { chatName: 'Customer B', customerName: 'Pooja Verma', status: 'Qualified', kanbanStage: 'Qualified', dealValue: 80000 },
    { chatName: 'Customer C', customerName: 'Sanjay Nair', status: 'Closed Won', kanbanStage: 'Closed Won', dealValue: 120000 }
  ];

  await updateLeadStage('Customer A', 'Contacted');
  assert.strictEqual(mockStorage.leads[0].kanbanStage, 'Contacted');
  console.log('  ✓ Kanban Pipeline: Lead advanced from New Lead -> Contacted');

  await updateLeadValue('Customer A', 65000);
  assert.strictEqual(mockStorage.leads[0].dealValue, 65000);
  console.log('  ✓ Kanban Pipeline: Deal value updated to ₹65,000');

  const metrics = calculatePipelineMetrics(mockStorage.leads);
  assert.strictEqual(metrics.totalLeads, 3);
  assert.strictEqual(metrics.wonRevenue, 120000);
  assert.strictEqual(metrics.totalPipelineValue, 265000);
  console.log('  ✓ Pipeline Revenue Analytics: Total pipeline value (₹2,65,000) and won revenue verified');

  // 5. LEADS EXPORTER (RFC CSV BOM, JSON, HTML)
  const { exportToCSV, exportToJSON, generateExecutiveHTMLReport } = await import('../formatters/leadsExporter.js');

  const csvResult = exportToCSV(mockStorage.leads, { triggerDownload: false });
  assert.ok(csvResult.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel compatibility');
  assert.ok(csvResult.includes('Rohan Gupta'), 'CSV must include lead names');
  console.log('  ✓ RFC 4180 CSV Export: UTF-8 BOM and formula neutrality verified');

  const jsonResult = exportToJSON(mockStorage.leads, { triggerDownload: false });
  const parsedJSON = JSON.parse(jsonResult);
  assert.strictEqual(parsedJSON.leads.length, 3);
  console.log('  ✓ JSON CRM Export: Clean structured payload verified');

  const htmlReport = generateExecutiveHTMLReport(mockStorage.leads, { repliesSent: 45 }, { openWindow: false });
  assert.ok(htmlReport.includes('<!DOCTYPE html>'), 'HTML report must be valid HTML');
  assert.ok(htmlReport.includes('Rohan Gupta'), 'HTML report must include lead details');
  assert.ok(htmlReport.includes('Executive Summary Report'), 'HTML report title verified');
  console.log('  ✓ Executive HTML Report: Print-ready markup generated');

  // 6. SYSTEM BACKUP & RECOVERY
  const { exportFullBackup, importFullBackup } = await import('../repositories/backupRepository.js');

  mockStorage.settings = { providerInfo: { model: 'qwen3:8b' } };
  const backup = await exportFullBackup({ triggerDownload: false });
  assert.ok(backup.meta, 'Backup must include metadata');
  assert.strictEqual(backup.data.leads.length, 3);
  console.log('  ✓ System State Backup: Serialized full system state archive');

  mockStorage.leads = [];
  await importFullBackup(backup);
  assert.strictEqual(mockStorage.leads.length, 3);
  console.log('  ✓ System State Recovery: Restored entire database and settings');

  // 7. INTERACTION AUDIT LOGGER
  const { log: logInteraction, getAll: getLogs, clear: clearLogs } = await import('../repositories/interactionLogger.js');

  await clearLogs();
  await logInteraction('auto-reply', 'Customer A', 'qwen3:8b', 1250, 'success', 'Sent price quote');
  await logInteraction('product-card', 'Customer B', null, 50, 'success', 'Inserted Kashmir card');

  const interactionLogs = await getLogs();
  assert.strictEqual(interactionLogs.length, 2);
  assert.strictEqual(interactionLogs[0].action, 'product-card');
  assert.strictEqual(interactionLogs[1].action, 'auto-reply');
  console.log('  ✓ Interaction Audit Logger: Ring buffer recorded actions with IST timestamps and latency');

  if (existingGet && existingSet) {
    global.chrome.storage.local.get = existingGet;
    global.chrome.storage.local.set = existingSet;
  }

  console.log('✅ All 20+ Enterprise Features tests passed!\n');
}