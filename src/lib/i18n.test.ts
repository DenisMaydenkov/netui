import { describe, expect, it } from 'vitest';
import { RU } from './ruDict';
import { duration, makePatterns, plural, units, type Match } from './ruPatterns';

// Same three layers as i18n.ts: exact dictionary, then pattern rules, then units.
let patterns: ReturnType<typeof makePatterns> = [];
function core(text: string): string {
  const exact = RU[text];
  if (exact !== undefined) return exact;
  for (const [re, rep] of patterns) {
    const m = re.exec(text);
    if (m) {
      const out = typeof rep === 'function' ? rep(m as unknown as Match) : text.replace(re, rep);
      if (out !== text) return out;
    }
  }
  return text;
}
patterns = makePatterns(core);

function translate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  let out = core(trimmed);
  const withUnits = units(out);
  if (withUnits !== out) out = withUnits;
  return out === trimmed ? raw : raw.replace(trimmed, () => out);
}

/** Terms and names that stay in Latin script on purpose. */
const IDENTITY = new Set([
  'df /overlay', 'DHCP', 'DHCP DNS', 'DNS', 'Esc', 'nas.lan', 'netui', 'netui-agent prepare',
  'netui-agent restore', 'opkg install --force-space netui.ipk', 'SSH', 'Tailscale', 'UPnP',
  'USB', 'VLAN', 'VPN', 'vpn.example.com', 'WireGuard',
]);

describe('Russian localization', () => {
  it('keeps every dictionary entry translated', () => {
    const untranslated = Object.entries(RU).filter(([k, v]) => k === v && !IDENTITY.has(k));
    expect(untranslated).toEqual([]);
    const empty = Object.entries(RU).filter(([, v]) => !v.trim());
    expect(empty).toEqual([]);
  });

  it('translates dashboard status and counts', () => {
    expect(translate('Online for 3d 4h 16m')).toBe('В сети 3д 4ч 16м');
    expect(translate('Your internet is up, through the VPN service, 12 devices connected')).toBe(
      'Интернет работает через VPN-сервис, 12 устройств подключено',
    );
    expect(translate('7 devices')).toBe('7 устройств');
    expect(translate('3 devices')).toBe('3 устройства');
    expect(translate('4 of 5 ports linked')).toBe('4 из 5 портов подключено');
    expect(translate('Channel 6: 3 networks')).toBe('Канал 6: 3 сети');
    expect(translate('Blocking 227 848 domains')).toBe('Блокируется 227 848 доменов');
  });

  it('translates sentences composed with live values', () => {
    expect(translate('Speed test 2d ago: 912 Mbps down, 42 Mbps up, 10 ms')).toBe(
      'Тест скорости 2д назад: 912 Мбит/с вниз, 42 Мбит/с вверх, 10 мс',
    );
    expect(translate('Allow + 3 rules')).toBe('Разрешить + 3 правила');
    expect(translate('Block + 1 rule')).toBe('Блокировать + 1 правило');
    expect(translate('Clients (2)')).toBe('Клиенты (2)');
    expect(translate('Assigned 192.168.1.101 to')).toBe('Назначен 192.168.1.101 для');
    expect(translate('released 192.168.1.123')).toBe('Освобождён 192.168.1.123');
    expect(translate('desktop-pc · 192.168.1.101 · port lan1')).toBe('desktop-pc · 192.168.1.101 · порт lan1');
    expect(translate('Only the VPN connection itself, and 2 sites or addresses that skip the VPN (kill switch on: nothing else if the VPN drops)')).toBe(
      'Только само VPN-подключение, а также 2 сайта или адреса, которые идут мимо VPN (kill switch включён: больше ничего, если VPN упадёт)',
    );
    expect(translate('While all devices use the VPN, the port forward and this router’s VPN server cannot be reached from the internet: their answers leave through the VPN, which drops them. Choose devices instead to keep them working.')).toBe(
      'Пока все устройства используют VPN, проброс порта и VPN-сервер этого роутера недоступны из интернета: ответы на них уходят через VPN, который их отбрасывает. Выберите устройства, чтобы оставить их в рабочем состоянии.',
    );
    expect(translate("From the router's in-memory log (500 most recent lines per read; older lines drop off as it fills, and it is cleared on reboot). Logins to netui itself are not logged by the router.")).toBe(
      'Из оперативного журнала роутера (последние 500 строк за чтение; старые строки вытесняются по мере заполнения, а при перезагрузке журнал очищается). Входы в сам netui роутер не журналирует.',
    );
    expect(translate('wan: 1000 Mbps full · in 1.2 Gbps, out 300 Mbps')).toBe(
      'wan: 1000 Мбит/с полный · вход 1.2 Гбит/с, выход 300 Мбит/с',
    );
  });

  it('is idempotent, so the DOM observer never loops', () => {
    const samples = [
      'Online for 3d 4h 16m',
      'Speed test 2d ago: 912 Mbps down, 42 Mbps up, 10 ms',
      'WiFi 5 GHz is on',
      'wan: 1000 Mbps full · in 1.2 Gbps, out 300 Mbps',
      'While all devices use the VPN, 2 port forwards cannot be reached from the internet: their answers leave through the VPN, which drops them. Choose devices instead to keep them working.',
      'Allow + 3 rules',
      'LAN to Internet: Custom',
      'IoT to here: Blocked',
      'Blocking 227 848 domains',
    ];
    for (const text of [...Object.keys(RU), ...samples]) {
      const once = translate(text);
      expect(translate(once), text).toBe(once);
    }
  });

  it('helpers: plural, duration, units', () => {
    expect(plural(1, 'устройство', 'устройства', 'устройств')).toBe('1 устройство');
    expect(plural(3, 'устройство', 'устройства', 'устройств')).toBe('3 устройства');
    expect(plural(12, 'устройство', 'устройства', 'устройств')).toBe('12 устройств');
    expect(duration('3d 4h 16m')).toBe('3д 4ч 16м');
    expect(duration('45s')).toBe('45с');
    expect(units('15 Mbps')).toBe('15 Мбит/с');
    expect(units('-64 dBm')).toBe('-64 дБм');
    expect(units('13 ms')).toBe('13 мс');
  });
});
