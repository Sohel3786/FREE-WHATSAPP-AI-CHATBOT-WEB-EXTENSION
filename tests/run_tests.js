// tests/run_tests.js
import { runLmStudioTests } from './lmstudio_regression.test.js';
import { runNvidiaProviderTests } from './nvidia_provider.test.js';
import { runOpenWeightsModelsTests } from './open_weights_models.test.js';
import { runCsvSecurityTests } from './csv_security.test.js';
import { runPromptsTests } from './prompts.test.js';
import { runBackgroundIntegrationTests } from './background_integration.test.js';
import { runChatSenderDiscriminationTests } from './chat_sender_discrimination.test.js';
import { runEnterpriseFeaturesTests } from './enterprise_features.test.js';
import { runImportCrawlerTests } from './import_crawler.test.js';

async function main() {
  console.log('====================================================');
  console.log('  UNREAL TALKER PRO v2.5.0 — AUTOMATED TEST SUITE   ');
  console.log('====================================================\n');

  try {
    await runChatSenderDiscriminationTests();
    await runEnterpriseFeaturesTests();
    await runImportCrawlerTests();
    await runLmStudioTests();
    await runNvidiaProviderTests();
    await runOpenWeightsModelsTests();
    runCsvSecurityTests();
    runPromptsTests();
    await runBackgroundIntegrationTests();

    console.log('====================================================');
    console.log('  🎉 ALL AUTOMATED REGRESSION TESTS PASSED!         ');
    console.log('====================================================');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ TEST SUITE FAILURE:');
    console.error(err);
    process.exit(1);
  }
}

main();
