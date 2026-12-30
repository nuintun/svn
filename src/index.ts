/**
 * @module index
 */

import { spawn } from 'node:child_process';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import * as core from '@actions/core';

type Locale = {
  checkout: string;
  update: string;
  commit: string;
  invalidCommand: string;
  missingInput: string;
  invalidLanguage: string;
  svnNotFound: string;
  commandFailed: string;
  emptyTarget: string;
  repositoryMismatch: string;
};

type SvnOptions = {
  globalArgs: string[];
  password: string;
};

class SvnError extends Error {
  constructor(
    message: string,
    readonly code: number | null
  ) {
    super(message);
  }
}

const locales: Record<string, Locale> = {
  en: {
    checkout: 'Checking out SVN repository: {repository}',
    update: 'Updating SVN working copy: {workspace}',
    commit: 'Committing SVN working copy: {workspace}',
    invalidCommand: 'Unsupported SVN command: {command}',
    missingInput: 'Input required: {name}',
    invalidLanguage: 'Unsupported language: {language}. Falling back to English.',
    svnNotFound: 'SVN client was not found. Make sure svn is installed and available in PATH.',
    commandFailed: 'SVN command failed with exit code {code}.',
    emptyTarget: 'The target path is not an SVN working copy and is not empty: {workspace}',
    repositoryMismatch: 'The target working copy does not match the specified SVN repository URL: {workspace}'
  },
  'zh-CN': {
    checkout: '正在检出 SVN 仓库：{repository}',
    update: '正在更新 SVN 工作副本：{workspace}',
    commit: '正在提交 SVN 工作副本：{workspace}',
    invalidCommand: '不支持的 SVN 命令：{command}',
    missingInput: '缺少必填参数：{name}',
    invalidLanguage: '不支持语言：{language}，将使用英文。',
    svnNotFound: '未找到 SVN 客户端，请确保已安装 svn 并且位于 PATH 中。',
    commandFailed: 'SVN 命令执行失败，退出码：{code}。',
    emptyTarget: '目标路径不是 SVN 工作副本，且目录非空：{workspace}',
    repositoryMismatch: '目标工作副本与指定的 SVN 仓库地址不匹配：{workspace}'
  }
};

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: false
});

type XmlObject = Record<string, unknown>;

const isXmlObject = (value: unknown): value is XmlObject =>
  value != null && typeof value === 'object' && !Array.isArray(value);

const getXmlObject = (value: unknown): XmlObject | undefined => {
  if (Array.isArray(value)) {
    return isXmlObject(value[0]) ? value[0] : undefined;
  }

  return isXmlObject(value) ? value : undefined;
};

const getXmlObjects = (value: unknown): XmlObject[] => {
  const values = Array.isArray(value) ? value : [value];

  return values.filter(isXmlObject);
};

const getXmlString = (value: unknown): string => {
  return typeof value === 'string' ? value : '';
};

const parseXml = (xml: string): XmlObject => {
  const result: unknown = xmlParser.parse(xml);

  if (!isXmlObject(result)) {
    throw new Error('Invalid XML output from SVN.');
  }

  return result;
};

const getInfo = async (options: SvnOptions, pathOrUrl: string): Promise<XmlObject> => {
  const xml = await runSvn(options, ['info', '--xml', '--', pathOrUrl], true);
  const info = getXmlObject(parseXml(xml).info);
  const entry = getXmlObject(info?.entry);

  if (!entry) {
    throw new Error('Invalid SVN info XML.');
  }

  return entry;
};

let locale = locales.en;

const translate = (key: keyof Locale, values: Record<string, string> = {}): string => {
  const message = locale[key];

  return message.replace(/\{(\w+)\}/g, (_, name: string) => {
    return values[name] ?? `{${name}}`;
  });
};

const getLanguage = (): string => {
  const language = core.getInput('language') || 'auto';

  if (language === 'auto') {
    const systemLanguage =
      process.env.LC_ALL ||
      process.env.LC_MESSAGES ||
      process.env.LANG ||
      'en';

    return /^zh(?:[-_]|$)/i.test(systemLanguage) ? 'zh-CN' : 'en';
  }

  if (/^zh(?:-cn)?$/i.test(language)) {
    return 'zh-CN';
  }

  if (/^en$/i.test(language)) {
    return 'en';
  }

  core.warning(locales.en.invalidLanguage.replace('{language}', language));

  return 'en';
};

const getInput = (name: string, required = false, trimWhitespace = true): string => {
  const input = core.getInput(name, { required: false, trimWhitespace });

  if (required && !input.trim()) {
    throw new Error(translate('missingInput', { name }));
  }

  return input;
};

const runSvn = (options: SvnOptions, commandArgs: string[], quiet = false): Promise<string> =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('svn', [...options.globalArgs, ...commandArgs], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (data: string) => {
      stdout += data;

      if (!quiet) {
        process.stdout.write(data);
      }
    });

    child.stderr.on('data', (data: string) => {
      stderr += data;

      if (!quiet) {
        process.stderr.write(data);
      }
    });

    child.stdin.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || settled) {
        return;
      }

      settled = true;
      rejectPromise(error);
    });

    if (options.password) {
      child.stdin.end(`${options.password}\n`);
    } else {
      child.stdin.end();
    }

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (settled) {
        return;
      }

      settled = true;

      if (error.code === 'ENOENT') {
        rejectPromise(new Error(translate('svnNotFound')));
        return;
      }

      rejectPromise(error);
    });

    child.once('close', code => {
      if (settled) {
        return;
      }

      settled = true;

      if (code === 0) {
        resolvePromise(stdout);
        return;
      }

      const message = quiet && stderr.trim()
        ? stderr.trim()
        : translate('commandFailed', { code: String(code) });

      rejectPromise(new SvnError(message, code));
    });
  });

const getSvnOptions = (): SvnOptions => {
  const username = getInput('username', true);
  const password = getInput('password', true, false);
  const certificateFailures = getInput('trustServerCertificate');

  core.setSecret(password);

  return {
    globalArgs: [
      '--no-auth-cache',
      '--non-interactive',
      '--username',
      username,
      '--password-from-stdin',
      ...(certificateFailures
        ? [`--trust-server-cert-failures=${certificateFailures}`]
        : [])
    ],
    password
  };
};

const getRepositoryInfo = async (options: SvnOptions, pathOrUrl: string): Promise<{ url: string; uuid: string }> => {
  const entry = await getInfo(options, pathOrUrl);
  const repository = getXmlObject(entry.repository);
  const url = getXmlString(entry.url).replace(/\/+$/, '');
  const uuid = getXmlString(repository?.uuid);

  if (!url || !uuid) {
    throw new Error('Invalid SVN repository info XML.');
  }

  return { url, uuid };
};

const getOutputs = async (options: SvnOptions, workspace: string): Promise<void> => {
  const entry = await getInfo(options, workspace);
  const revision = getXmlString(entry['@_revision']);
  const log = await runSvn(options, ['log', '--xml', '--revision', revision, '--limit', '1', '--', workspace], true);
  const logEntries = getXmlObject(parseXml(log).log);
  const logEntry = getXmlObject(logEntries?.logentry);
  const message = getXmlString(logEntry?.msg);

  core.setOutput('revision', revision);
  core.setOutput('message', message);
};

const checkout = async (options: SvnOptions, repository: string, workspace: string, revision: string): Promise<void> => {
  let workspaceInfo: XmlObject | undefined;

  try {
    workspaceInfo = await getInfo(options, workspace);
  } catch (error) {
    if (!(error instanceof SvnError) || !/\bE155007:/.test(error.message)) {
      throw error;
    }
  }

  if (workspaceInfo && getXmlObject(workspaceInfo['wc-info'])) {
    const [workspaceRepository, repositoryInfo] = await Promise.all([
      getRepositoryInfo(options, workspace),
      getRepositoryInfo(options, repository)
    ]);

    if (workspaceRepository.uuid !== repositoryInfo.uuid || workspaceRepository.url !== repositoryInfo.url) {
      throw new Error(translate('repositoryMismatch', { workspace }));
    }

    core.info(translate('update', { workspace }));

    await runSvn(options, [
      'update',
      ...(revision ? ['--revision', revision] : []),
      workspace
    ]);

    return;
  }

  try {
    const workspaceStats = await stat(workspace);

    if (!workspaceStats.isDirectory() || (await readdir(workspace)).length > 0) {
      throw new Error(translate('emptyTarget', { workspace }));
    }
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }

  await mkdir(dirname(workspace), { recursive: true });

  core.info(translate('checkout', { repository }));

  await runSvn(options, [
    'checkout',
    ...(revision ? ['--revision', revision] : []),
    repository,
    workspace
  ]);
};

const removeMissingFiles = async (options: SvnOptions, workspace: string): Promise<void> => {
  const status = await runSvn(options, ['status', '--quiet', '--xml', '--', workspace], true);
  const statusXml = getXmlObject(parseXml(status).status);
  const targets = getXmlObjects(statusXml?.target);
  const entries = targets.flatMap(item => getXmlObjects(getXmlObject(item)?.entry));
  const missing = entries.filter(entry => {
    const wcStatus = getXmlObject(entry['wc-status']);

    return wcStatus?.['@_item'] === 'missing';
  });

  for (const entry of missing) {
    const path = getXmlString(entry['@_path']);

    if (path) {
      await runSvn(options, ['delete', '--force', '--', resolve(path)]);
    }
  }
};

const commit = async (options: SvnOptions, workspace: string, message: string): Promise<void> => {
  core.info(translate('commit', { workspace }));

  await removeMissingFiles(options, workspace);
  await runSvn(options, ['add', '--force', workspace]);
  await runSvn(options, ['commit', '--message', message, workspace]);
};

const main = async (): Promise<void> => {
  locale = locales[getLanguage()];

  const command = getInput('command', true);

  if (command !== 'checkout' && command !== 'commit') {
    throw new Error(translate('invalidCommand', { command }));
  }

  const workspace = resolve(getInput('workspace', true));

  if (command === 'checkout') {
    const repository = getInput('repository', true);
    const revision = getInput('revision');
    const options = getSvnOptions();

    await checkout(options, repository, workspace, revision);
    await getOutputs(options, workspace);
    return;
  }

  const message = getInput('message', true, false);
  const options = getSvnOptions();

  await commit(options, workspace, message);
  await getOutputs(options, workspace);
};

main().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
