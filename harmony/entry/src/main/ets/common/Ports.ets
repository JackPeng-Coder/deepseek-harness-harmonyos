import { buffer } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import { Log } from './Log';

/** Parsed contents of the ready marker written atomically by the Node host entry. */
export class ReadyInfo {
  port: number = 0;
  host: string = '127.0.0.1';
  startedAt: number = 0;
  version: string = '';
  /** Full loopback URL including the one-time launch token; never log this value. */
  urlWithToken: string = '';

  ok(): boolean {
    return this.port > 0 && this.port <= 65535;
  }

  /** Origin without credentials, for logs and origin checks. */
  origin(): string {
    return 'http://' + this.host + ':' + this.port;
  }

  /** URL handed to ArkWeb: the marker URL with token, or the bare origin as a fallback. */
  entryUrl(): string {
    if (this.urlWithToken.length > 0) {
      return this.urlWithToken;
    }
    return this.origin() + '/';
  }
}

/**
 * Minimal marker and log parsers.
 *
 * The marker and log lines are produced by our own Node host entry. Parsing the few keys by
 * hand keeps the ArkTS side free of dynamic JSON objects and gives a safe empty result for
 * partially written files.
 */
export class Ports {
  /** Read a small UTF-8 text file. Returns '' when missing or unreadable. */
  static readText(path: string): string {
    if (path.length === 0) {
      return '';
    }
    try {
      if (!fs.accessSync(path)) {
        return '';
      }
      const stat: fs.Stat = fs.statSync(path);
      if (stat.size <= 0) {
        return '';
      }
      const size: number = stat.size > 65536 ? 65536 : stat.size;
      const file: fs.File = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        const ab: ArrayBuffer = new ArrayBuffer(size);
        const read: number = fs.readSync(file.fd, ab);
        if (read <= 0) {
          return '';
        }
        return buffer.from(ab.slice(0, read)).toString('utf-8');
      } finally {
        fs.closeSync(file);
      }
    } catch (error) {
      Log.warn('readText failed ' + path + ': ' + JSON.stringify(error));
      return '';
    }
  }

  static numberAfterKey(text: string, key: string): number {
    const marker: string = '"' + key + '"';
    const at: number = text.indexOf(marker);
    if (at < 0) {
      return 0;
    }
    let i: number = at + marker.length;
    while (i < text.length && (text.charAt(i) === ':' || text.charAt(i) === ' ')) {
      i++;
    }
    let digits: string = '';
    while (i < text.length) {
      const ch: string = text.charAt(i);
      if (ch >= '0' && ch <= '9') {
        digits += ch;
        i++;
      } else {
        break;
      }
    }
    if (digits.length === 0) {
      return 0;
    }
    return Number.parseInt(digits, 10);
  }

  static stringAfterKey(text: string, key: string): string {
    const marker: string = '"' + key + '"';
    const at: number = text.indexOf(marker);
    if (at < 0) {
      return '';
    }
    let i: number = at + marker.length;
    while (i < text.length && (text.charAt(i) === ':' || text.charAt(i) === ' ')) {
      i++;
    }
    if (i >= text.length || text.charAt(i) !== '"') {
      return '';
    }
    i++;
    let value: string = '';
    while (i < text.length) {
      const ch: string = text.charAt(i);
      if (ch === '"') {
        break;
      }
      value += ch;
      i++;
    }
    return value;
  }

  static parseMarker(text: string): ReadyInfo {
    const info: ReadyInfo = new ReadyInfo();
    info.port = Ports.numberAfterKey(text, 'port');
    info.startedAt = Ports.numberAfterKey(text, 'startedAt');
    const host: string = Ports.stringAfterKey(text, 'host');
    info.host = host.length > 0 ? host : '127.0.0.1';
    info.version = Ports.stringAfterKey(text, 'version');
    info.urlWithToken = Ports.stringAfterKey(text, 'url');
    return info;
  }

  static readMarker(path: string): ReadyInfo {
    return Ports.parseMarker(Ports.readText(path));
  }

  static parseReadyLog(text: string): ReadyInfo {
    const at: number = text.lastIndexOf('ARK_SERVER_READY');
    if (at < 0) {
      return new ReadyInfo();
    }
    return Ports.parseMarker(text.substring(at));
  }

  static parseFatal(text: string): string {
    const at: number = text.lastIndexOf('ARK_SERVER_FATAL');
    if (at < 0) {
      return '';
    }
    const tail: string = text.substring(at);
    const reason: string = Ports.stringAfterKey(tail, 'reason');
    return reason.length > 0 ? reason : 'unknown (see server.log)';
  }
}
