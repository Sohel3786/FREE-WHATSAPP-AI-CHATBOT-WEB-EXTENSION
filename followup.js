// utils/followup.js
import { getStorage, setStorage } from './storage.js';
import { logEvent } from './logger.js';
import { callLLM } from './index.js';

export async function scheduleFollowUp(chatName, chatContext, providerInfo, delayHours, industryMode) {
  const alarmName = `followup_${chatName}_${Date.now()}`;
  const delayInMinutes = delayHours * 60;

  // Store follow-up job details
  const { followUpJobs = {} } = await getStorage('followUpJobs');
  followUpJobs[alarmName] = {
    chatName,
    chatContext,
    providerInfo,
    industryMode,
    scheduledFor: Date.now() + delayInMinutes * 60000,
    status: 'pending'
  };

  await setStorage({ followUpJobs });
  
  if (chrome.alarms && chrome.alarms.create) {
    chrome.alarms.create(alarmName, {
      delayInMinutes: delayInMinutes
    });
  }
  
  await logEvent('info', 'followup_scheduled', { chatName, delayHours });
}

export async function handleFollowUpAlarm(alarm) {
  if (!alarm.name.startsWith('followup_')) return;

  // Respect master kill switch — don't generate drafts if bot is offline
  const { botEnabled = false } = await getStorage('botEnabled');
  if (!botEnabled) {
    console.log('[UTP FollowUp] Bot is disabled. Deferring follow-up alarm:', alarm.name);
    return;
  }

  const { followUpJobs = {} } = await getStorage('followUpJobs');
  const job = followUpJobs[alarm.name];

  if (!job || job.status !== 'pending') return;

  try {
    // Generate follow up message
    const replyDraft = await callLLM(job.chatContext, job.providerInfo, job.industryMode, true);
    
    job.status = 'ready';
    job.draft = replyDraft;
    
    // We can't directly inject into WhatsApp from background if the chat isn't active.
    // Instead, we store it and alert the user via side panel.
    await setStorage({ followUpJobs });
    await logEvent('info', 'followup_ready', { chatName: job.chatName });

  } catch (err) {
    job.status = 'error';
    job.error = err.message;
    await setStorage({ followUpJobs });
    await logEvent('error', 'followup_failed', { chatName: job.chatName, error: err.message });
  }
}

export async function cancelFollowUp(chatName) {
  const { followUpJobs = {} } = await getStorage('followUpJobs');
  let cancelled = 0;
  
  for (const [alarmName, job] of Object.entries(followUpJobs)) {
    if (job.chatName === chatName && job.status === 'pending') {
      try {
        if (chrome.alarms && chrome.alarms.clear) {
          await chrome.alarms.clear(alarmName);
        }
      } catch (_) {}
      job.status = 'cancelled';
      cancelled++;
    }
  }
  
  if (cancelled > 0) {
    await setStorage({ followUpJobs });
    await logEvent('info', 'followup_cancelled', { chatName, count: cancelled });
  }
}
