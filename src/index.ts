/**
 * @module index
 */

import * as core from '@actions/core';
import { spawn } from 'node:child_process';
import { XMLParser } from 'fast-xml-parser';
import { dirname, resolve } from 'node:path';
import { mkdir, readdir, stat } from 'node:fs/promises';

type Locale = {
  commit: string;
  update: string;
  checkout: string;
  svnNotFound: string;
  missingInput: string;
  commandFailed: string;
  invalidCommand: string;
  invalidWorkspace: string;
  workspaceNotEmpty: string;
  repositoryMismatch: string;
};

type SvnOptions = {
  password: string;
  globalArgs: string[];
};

const locales: Record<string, Locale> = {
  en: {
    commit: 'Committing SVN working copy: {workspace}',
    update: 'Updating SVN working copy: {workspace}',
    checkout: 'Checking out SVN repository: {repository}',
    svnNotFound: 'SVN client was not found. Make sure svn is installed and available in PATH.',
    missingInput: 'Input required: {name}',
    commandFailed: 'SVN command failed with exit code {code}.',
    invalidCommand: 'Unsupported SVN command: {command}',
    invalidWorkspace: 'The target path is not a directory: {workspace}',
    workspaceNotEmpty: 'The target directory is not empty: {workspace}',
    repositoryMismatch: 'The target working copy does not match the specified SVN repository URL: {workspace}'
  },
  'zh-CN': {
    commit: '正在提交 SVN 工作副本：{workspace}',
    update: '正在更新 SVN 工作副本：{workspace}',
    checkout: '正在检出 SVN 仓库：{repository}',
    svnNotFound: '未找到 SVN 客户端，请确保已安装 svn 并且位于 PATH 中。',
    missingInput: '缺少必填参数：{name}',
    commandFailed: 'SVN 命令执行失败，退出码：{code}。',
    invalidCommand: '不支持的 SVN 命令：{command}',
    invalidWorkspace: '目标路径不是目录：{workspace}',
    workspaceNotEmpty: '目标目录不为空：{workspace}',
    repositoryMismatch: '目标工作副本与指定的 SVN 仓库地址不匹配：{workspace}'
  }
};

const xmlParser = new XMLParser({
  attributeNamePrefix: '@',
  ignoreAttributes: false,
  allowBooleanAttributes: true,
  parseTagValue: false,
  trimValues: false
});

type XmlObject<T extends object = Record<string, unknown>> = T;

type InfoEntry = XmlObject<{
  url?: string;
  repository?: {
    uuid?: string;
  };
  'wc-info'?: {
    'wcroot-abspath'?: string;
  };
}>;

type InfoDocument = XmlObject<{
  entry?: InfoEntry;
}>;

type LogEntry = XmlObject<{
  '@revision'?: string;
  msg?: string;
}>;

type LogDocument = XmlObject<{
  logentry?: LogEntry | LogEntry[];
}>;

function isXmlObject(value: unknown): value is XmlObject {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function getXmlObject<T extends object = Record<string, unknown>>(value: unknown): XmlObject<T> | undefined {
  if (Array.isArray(value)) {
    return isXmlObject(value[0]) ? (value[0] as XmlObject<T>) : undefined;
  }

  return isXmlObject(value) ? (value as XmlObject<T>) : undefined;
}

function getXmlObjects(value: unknown): XmlObject[] {
  const values = Array.isArray(value) ? value : [value];

  return values.filter(isXmlObject);
}

function getXmlString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseXml(xml: string): XmlObject {
  const result: unknown = xmlParser.parse(xml);

  if (!isXmlObject(result)) {
    throw new Error('Invalid XML output from SVN.');
  }

  return result;
}

async function getInfo(options: SvnOptions, pathOrUrl: string): Promise<InfoEntry> {
  const xml = await runSvn(options, ['info', '--xml', '--', pathOrUrl], true);
  const info = getXmlObject<InfoDocument>(parseXml(xml).info);
  const entry = getXmlObject<InfoEntry>(info?.entry);

  if (!entry) {
    throw new Error('Invalid SVN info XML.');
  }

  return entry;
}

let locale = locales.en;

function translate(key: keyof Locale, values: Record<string, string> = {}): string {
  const message = locale[key];

  return message.replace(/\{(\w+)\}/g, (_, name: string) => {
    return values[name] ?? `{${name}}`;
  });
}

function getLanguage(): string {
  const language = getInput('language') || 'en';

  if (/^zh(?:-cn)?$/i.test(language)) {
    return 'zh-CN';
  }

  if (/^en$/i.test(language)) {
    return 'en';
  }

  core.warning(`Unsupported language "${language}", falling back to en.`);

  return 'en';
}

function getInput(name: string, required = false, trimWhitespace = true): string {
  const input = core.getInput(name, { required: false, trimWhitespace });

  if (required && !input.trim()) {
    throw new Error(translate('missingInput', { name }));
  }

  return input;
}

function runSvn(options: SvnOptions, commandArgs: string[], captureOutput = false): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let stdout = '';

    const child = spawn('svn', [...options.globalArgs, ...commandArgs], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (data: string) => {
      if (captureOutput) {
        stdout += data;
      } else {
        process.stdout.write(data);
      }
    });

    child.stderr.on('data', (data: string) => {
      if (captureOutput) {
        stderr += data;
      } else {
        process.stderr.write(data);
      }
    });

    child.stdin.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') {
        child.kill();
        reject(error);
      }
    });

    child.stdin.end(`${options.password}\n`);

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        reject(new Error(translate('svnNotFound')));
      } else {
        reject(error);
      }
    });

    child.once('close', code => {
      if (code === 0) {
        resolve(stdout);
      } else {
        const message =
          captureOutput && stderr.trim()
            ? stderr.trim()
            : translate('commandFailed', {
                code: `${code}`
              });

        reject(new Error(message));
      }
    });
  });
}

function getSvnOptions(): SvnOptions {
  const username = getInput('username', true);
  const password = getInput('password', true, false);
  const certificateFailures = getInput('trustServerCertificate');

  core.setSecret(username);
  core.setSecret(password);

  return {
    password,
    globalArgs: [
      '--no-auth-cache',
      '--non-interactive',
      '--username',
      username,
      '--password-from-stdin',
      ...(certificateFailures ? [`--trust-server-cert-failures=${certificateFailures}`] : [])
    ]
  };
}

function getRepositoryInfo(entry: InfoEntry): { url: string; uuid: string } {
  const uuid = getXmlString(entry.repository?.uuid);
  const url = getXmlString(entry.url).replace(/\/+$/, '');

  if (!url || !uuid) {
    throw new Error('Invalid SVN repository info XML.');
  }

  return { url, uuid };
}

function isSamePath(source: string, target: string): boolean {
  const resolvedSource = resolve(source);
  const resolvedTarget = resolve(target);

  if (process.platform === 'win32') {
    return resolvedSource.toLowerCase() === resolvedTarget.toLowerCase();
  }

  return resolvedSource === resolvedTarget;
}

async function getOutputs(options: SvnOptions, workspace: string): Promise<void> {
  const log = await runSvn(options, ['log', '--xml', '--limit', '1', '--', workspace], true);
  const logEntries = getXmlObject<LogDocument>(parseXml(log).log);
  const logEntry = getXmlObject<LogEntry>(logEntries?.logentry);
  const revision = logEntry?.['@revision'] ?? '';

  if (!logEntry || !revision || typeof logEntry.msg !== 'string') {
    throw new Error('Invalid SVN log XML.');
  }

  core.setOutput('revision', revision);
  core.setOutput('message', logEntry.msg);
}

async function checkout(options: SvnOptions, repository: string, workspace: string, revision: string): Promise<void> {
  let workspaceStats: Awaited<ReturnType<typeof stat>> | undefined;

  try {
    workspaceStats = await stat(workspace);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }

  let workspaceInfo: InfoEntry | undefined;

  if (workspaceStats) {
    if (!workspaceStats.isDirectory()) {
      throw new Error(translate('invalidWorkspace', { workspace }));
    }

    let hasSvnDirectory = false;

    try {
      hasSvnDirectory = (await stat(resolve(workspace, '.svn'))).isDirectory();
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
    }

    if (hasSvnDirectory) {
      workspaceInfo = await getInfo(options, workspace);
    }
  }

  if (workspaceInfo) {
    const workingCopy = workspaceInfo['wc-info'];
    const workingCopyRoot = getXmlString(workingCopy?.['wcroot-abspath']);

    if (
      !workingCopy ||
      !workingCopyRoot ||
      !isSamePath(workingCopyRoot, workspace)
    ) {
      throw new Error(`Invalid SVN working copy: ${workspace}`);
    }

    const workspaceRepository = getRepositoryInfo(workspaceInfo);
    const repositoryInfo = getRepositoryInfo(await getInfo(options, repository));

    if (workspaceRepository.uuid !== repositoryInfo.uuid || workspaceRepository.url !== repositoryInfo.url) {
      throw new Error(translate('repositoryMismatch', { workspace }));
    }

    core.info(translate('update', { workspace }));

    await runSvn(options, ['update', ...(revision ? ['--revision', revision] : []), workspace]);
  } else {
    if (workspaceStats && (await readdir(workspace)).length > 0) {
      throw new Error(translate('workspaceNotEmpty', { workspace }));
    }

    await mkdir(dirname(workspace), { recursive: true });

    core.info(translate('checkout', { repository }));

    await runSvn(options, ['checkout', ...(revision ? ['--revision', revision] : []), repository, workspace]);
  }
}

async function removeMissingFiles(options: SvnOptions, workspace: string): Promise<void> {
  const status = await runSvn(options, ['status', '--quiet', '--xml', '--', workspace], true);
  const statusXml = getXmlObject(parseXml(status).status);
  const targets = getXmlObjects(statusXml?.target);
  const entries = targets.flatMap(item => getXmlObjects(getXmlObject(item)?.entry));
  const missing = entries.filter(entry => {
    const wcStatus = getXmlObject(entry['wc-status']);

    return wcStatus?.['@item'] === 'missing';
  });

  for (const entry of missing) {
    const path = getXmlString(entry['@path']);

    if (path) {
      await runSvn(options, ['delete', '--force', '--', resolve(path)]);
    }
  }
}

async function commit(options: SvnOptions, workspace: string, message: string): Promise<void> {
  core.info(translate('commit', { workspace }));

  await removeMissingFiles(options, workspace);
  await runSvn(options, ['add', '--force', workspace]);

  await runSvn(options, ['commit', '--message', message, workspace]);
}

async function main(): Promise<void> {
  locale = locales[getLanguage()];

  const command = getInput('command', true);

  if (command !== 'checkout' && command !== 'commit') {
    throw new Error(translate('invalidCommand', { command }));
  }

  const workspace = resolve(getInput('workspace', true));

  const options = getSvnOptions();

  if (command === 'checkout') {
    const revision = getInput('revision');
    const repository = getInput('repository', true);

    await checkout(options, repository, workspace, revision);
  } else {
    const message = getInput('message', true, false);

    await commit(options, workspace, message);
  }

  await getOutputs(options, workspace);
}

main().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : `${error}`);
});
