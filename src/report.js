const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./storage');
const activity = require('./activity');
const { makeEmbed } = require('./utils');

const REPORTS_DIR = path.join(__dirname, '..', 'data', 'reports');

// Returns the reports index of a guild (guild.reports).
function guildReports(guildId) {
  const settings = store.guild(guildId);
  settings.reports ??= {};
  return settings.reports;
}

// Writes a full report file under data/reports/<guild>-<id>.json for durable storage.
function writeReportFile(guildId, reportId, report) {
  try {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORTS_DIR, `${guildId}-${reportId}.json`), JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('Report file write failed:', err.message);
  }
}

// Stores a bug report on the guild record and mirrors it to disk. No network call here:
// the ticket must open instantly and the GitHub issue is created in the background.
function createReport(guildId, userId, category, description) {
  const reports = guildReports(guildId);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const report = {
    id,
    userId,
    category,
    description,
    createdAt: Date.now(),
    status: 'open',
    ticketId: null,
    issueUrl: null,
  };
  reports[id] = report;
  if (Object.keys(reports).length > 500) {
    const oldest = Object.keys(reports).sort((a, b) => reports[a].createdAt - reports[b].createdAt)[0];
    delete reports[oldest];
  }
  store.save();
  writeReportFile(guildId, id, report);

  activity.record(guildId, {
    kind: 'report',
    title: 'Bug report submitted',
    detail: `**Category:** ${category}\n**Description:** ${description}\n**Submitted by:** <@${userId}>`,
    userId,
    meta: { category, reportId: id },
  });

  return report;
}

// Creates the GitHub issue for an existing report and announces the link in its ticket channel.
// Failure is logged, never thrown: a missing token or a GitHub outage must not break /report.
async function openGitHubIssue(guildId, report, channel) {
  if (!config.githubToken) return null;
  try {
    const issue = await createGitHubIssue(report.category, report.description, report.userId);
    if (!issue.ok) return null;

    report.issueUrl = issue.html_url;
    store.save();
    writeReportFile(guildId, report.id, report);
    activity.record(guildId, {
      kind: 'report',
      title: 'GitHub issue opened',
      detail: `**Issue:** ${issue.html_url}\n**Category:** ${report.category}`,
      userId: report.userId,
      meta: { reportId: report.id, issueUrl: issue.html_url },
    });

    if (channel) {
      await channel
        .send({
          embeds: [
            makeEmbed(
              'info',
              `GitHub issue #${issue.number} opened`,
              `A tracking issue was created for this report: <${issue.html_url}>`,
            ),
          ],
        })
        .catch(() => {});
    }
    return issue;
  } catch (err) {
    console.error('Report: GitHub issue failed:', err.message);
    return null;
  }
}

// Posts to GitHub Issues using the REST API. Returns { ok, html_url, number }.
async function createGitHubIssue(category, description, userId) {
  const token = config.githubToken;
  const repo = config.githubRepo ?? 'itzremyx/Scoutbot';
  if (!token) return { ok: false, reason: 'GITHUB_TOKEN is not set' };

  const title = `[${category}] ${description.replace(/\s+/g, ' ').slice(0, 80)}`;
  const body = [
    `**Submitted by:** <@${userId}>`,
    `**Category:** ${category}`,
    '',
    '**Description:**',
    description,
    '',
    '---',
    '*Opened by ScoutBot /report*',
  ].join('\n');

  const response = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Scoutbot',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title, body }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`GitHub ${response.status} ${text.slice(0, 200)}`);
  }

  const data = await response.json();
  return { ok: true, html_url: data.html_url, number: data.number };
}

module.exports = { createReport, createGitHubIssue, openGitHubIssue, guildReports, writeReportFile };
