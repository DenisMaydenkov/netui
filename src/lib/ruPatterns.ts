// Pattern rules for strings the dictionary cannot match exactly: counts,
// durations, units, addresses, and sentences composed with live values.
// Applied after the exact dictionary lookup; the first matching rule wins.
// A rule is [regexp, replacement] or [regexp, (match) => string].

/** Capture groups by index (0 is the whole match). Groups that did not take
 * part in the match are undefined at runtime; the rules check them before use. */
export interface Match {
  0: string;
  1: string;
  2: string;
  3: string;
  4: string;
  5: string;
  6: string;
  7: string;
  8: string;
  9: string;
  [i: number]: string;
}
export type Rule = [RegExp, string | ((m: Match) => string)];

/** Russian plural: plural(2, 'устройство', 'устройства', 'устройств') -> "2 устройства". */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return `${n} ${many}`;
  if (b > 1 && b < 5) return `${n} ${few}`;
  if (b === 1) return `${n} ${one}`;
  return `${n} ${many}`;
}

/** "3d 4h 16m" -> "3д 4ч 16м"; "45s" -> "45с". */
export function duration(s: string): string {
  const u: Record<string, string> = { d: 'д', h: 'ч', m: 'м', s: 'с' };
  return s.replace(/(\d+)\s*([dhms])(?![a-z])/g, (_, n: string, k: string) => `${n}${u[k]}`);
}

/** Units shown next to numbers: "1.5 Mbps" -> "1.5 Мбит/с", "80 MHz" -> "80 МГц". */
export function units(s: string): string {
  return s
    .replace(/\bTbps\b/g, 'Тбит/с')
    .replace(/\bGbps\b/g, 'Гбит/с')
    .replace(/\bMbps\b/g, 'Мбит/с')
    .replace(/\bKbps\b/g, 'Кбит/с')
    .replace(/(^|[\s\d.,])bps\b/g, '$1бит/с')
    .replace(/\bMHz\b/g, 'МГц')
    .replace(/\bGHz\b/g, 'ГГц')
    .replace(/\bdBm\b/g, 'дБм')
    .replace(/\bKB\b/g, 'КБ')
    .replace(/\bMB\b/g, 'МБ')
    .replace(/\bGB\b/g, 'ГБ')
    .replace(/\bTB\b/g, 'ТБ')
    .replace(/(\d)\s?ms\b/g, '$1 мс');
}

/** Rules factory; `tr` translates a nested phrase through the dictionary and rules. */
export function makePatterns(tr: (s: string) => string): Rule[] {
  const P = plural;
  const D = duration;
  const dev = (n: number) => P(n, 'устройство', 'устройства', 'устройств');
  const net = (n: number) => P(n, 'сеть', 'сети', 'сетей');
  const zone = (s: string) => (s === 'here' ? 'сюда' : tr(s));
  const verdict: Record<string, string> = {
    Allow: 'Разрешить',
    Block: 'Блокировать',
    Custom: 'Настроить',
    'Not filtered': 'Не фильтруется',
    Everything: 'Всё',
    Blocked: 'Заблокировано',
  };
  const dur = String.raw`\d+[dhms](?:\s+\d+[dhms])*`;
  const durRe = new RegExp(`^(${dur})$`);

  return [
    // ---- dashboard: internet status ----
    [/^(.+?), (\d+) devices? connected$/, (m) => `${tr(m[1])}, ${dev(+m[2])} подключено`],
    [/^(.+?)\. (\d+) devices? connected$/, (m) => `${tr(m[1])}. ${dev(+m[2])} подключено`],
    [/^(\d+) devices? connected$/, (m) => `${dev(+m[1])} подключено`],
    [/^Online for (.+)$/, (m) => `В сети ${D(m[1])}`],
    [/^Online through (.+)$/, (m) => `В сети через ${tr(m[1])}`],
    [/^Router up for (.+)$/, (m) => `Роутер работает ${D(m[1])}`],
    [/^Up (\d+[dhms].*)$/, (m) => `Работает ${D(m[1])}`],
    [/^· via (.+)$/, '· через $1'],
    [/^(.+) still connected to your network\.$/, '$1 всё ещё подключено к вашей сети.'],
    [/^device is$/, 'устройство'],
    [/^devices are$/, 'устройств'],
    [/^(\d+) min ago$/, '$1 мин назад'],
    [/^(\d+) h ago$/, '$1 ч назад'],
    [/^(\d+[dhms](?:\s+\d+[dhms])*) ago$/, (m) => `${D(m[1])} назад`],
    [/^(.+) left$/, (m) => (durRe.test(m[1]) ? `${D(m[1])} осталось` : `${tr(m[1])} осталось`)],
    [/^Last seen (.+) ago$/, (m) => `Последний раз в сети ${D(m[1])} назад`],
    [/^(\d{2}\.\d{2}\.\d{4}, [\d:]+) \((.+?)\)$/, (m) => `${m[1]} (${tr(m[2])})`],
    [/^Speed test (.+? ago): (.+)$/, (m) => `Тест скорости ${tr(m[1])}: ${tr(m[2])}`],
    [/^(.+) down, (.+) up, (.+)$/, '$1 вниз, $2 вверх, $3'],
    [/^(.+) · (.+) now$/, (m) => `${m[1]} · ${tr(m[2])} сейчас`],
    [/^(\d+)% our own transmit$/, '$1% наша передача'],
    [/^([\d.]+) · ([\d.]+) over 5 \/ 15 min$/, '$1 · $2 за 5 / 15 мин'],
    [/^Average signal (.+)$/, (m) => `Средний сигнал ${m[1]}`],
    [/^Weak signal \((.+)\)$/, (m) => `Слабый сигнал (${m[1]})`],
    [/^Low link rate \((.+) of (.+) Mbps possible\)$/, 'Низкая скорость соединения ($1 из $2 Мбит/с возможно)'],

    // ---- counts ----
    [/^(\d+) devices? on (.+)$/, (m) => `${dev(+m[1])} в ${tr(m[2])}`],
    [/^(\d+) devices?$/, (m) => dev(+m[1])],
    [/^(\d+) WiFi · (\d+) wired$/, (m) => `${m[1]} Wi-Fi · ${P(+m[2], 'проводное', 'проводных', 'проводных')}`],
    [/^(\d+) online · (\d+) known$/, '$1 в сети · $2 известно'],
    [/^(\d+) of (\d+) ports linked · (\d+) devices?$/, (m) => `${m[1]} из ${P(+m[2], 'порта', 'портов', 'портов')} подключено · ${dev(+m[3])}`],
    [/^(\d+) of (\d+) ports linked$/, (m) => `${m[1]} из ${P(+m[2], 'порта', 'портов', 'портов')} подключено`],
    [/^(\d+) of (\d+) devices? online$/, (m) => `${m[1]} из ${P(+m[2], 'устройства', 'устройств', 'устройств')} в сети`],
    [/^of (\d+) online$/, 'из $1 онлайн'],
    [/^(\d+) of (\d+)$/, '$1 из $2'],
    [/^of (.+)$/, 'из $1'],
    [/^(\d+) networks? nearby$/, (m) => `${net(+m[1])} рядом`],
    [/^Channel (\d+): (\d+) networks?$/, (m) => `Канал ${m[1]}: ${net(+m[2])}`],
    [/^Channel (\d+) · (.+) · (\d+) devices?$/, (m) => `Канал ${m[1]} · ${m[2]} · ${dev(+m[3])}`],
    [/^Channel (\d+)$/, 'Канал $1'],
    [/^Channel (\d+) needs a radar check$/, 'Каналу $1 нужна проверка радара'],
    [/^Ch (\d+) · (.+)$/, 'Кан. $1 · $2'],
    [/^(\d+) of (\d+) answered(?:, ([\d.]+) ms on average)?$/, (m) => `Ответов: ${m[1]} из ${m[2]}${m[3] ? `, в среднем ${m[3]} мс` : ''}`],
    [/^Blocking ([\d\s\u00a0]+) domains$/, 'Блокируется $1 доменов'],
    [/^(Allow|Block) \+ (\d+) rules?$/, (m) => `${verdict[m[1]]} + ${P(+m[2], 'правило', 'правила', 'правил')}`],
    [/^Clients \((\d+)\)$/, 'Клиенты ($1)'],
    [/^Can’t reach (\d+) networks?$/, 'Недоступно сетей: $1'],
    [/^Notifications \((\d+) new\)$/, 'Уведомления (новых: $1)'],
    [/^Step (\d+) of (\d+): (.+)$/, (m) => `Шаг ${m[1]} из ${m[2]}: ${tr(m[3])}`],
    [/^(\d+) min$/, '$1 мин'],
    [/^([\d.]+ [KMGT]?B) of ([\d.]+ [KMGT]?B)$/, '$1 из $2'],
    [/^(\d+) VLANs?$/, (m) => `${m[1]} VLAN`],
    [/^VLAN filtering · (\d+) VLANs?$/, 'Фильтрация VLAN · $1 VLAN'],

    // ---- buttons / labels composed with a name ----
    [/^Share "(.+)"$/, 'Поделиться «$1»'],
    [/^Share (.+)$/, 'Поделиться $1'],
    [/^Signed in as (.+)$/, 'Вы вошли как $1'],
    [/^Sign out (.+)$/, 'Выйти из $1'],
    [/^Enable (.+)$/, 'Включить $1'],
    [/^Remove mapping (.+)$/, 'Удалить проброс $1'],
    [/^Remove (.+)$/, 'Удалить $1'],
    [/^Install (.+)$/, 'Установить $1'],
    [/^Role of (.+)$/, 'Роль $1'],
    [/^and on (.+)$/, 'и на $1'],
    [/^Change to (.+)$/, (m) => `Сменить на ${tr(m[1])}`],

    // ---- ports / links / radios ----
    [/^Port (.+): link up$/, 'Порт $1: подключён'],
    [/^Port (.+): no link$/, 'Порт $1: нет линка'],
    [/^Ports (.+)$/, 'Порты $1'],
    [/^Port (\S+)$/, 'Порт $1'],
    [/^Wired \((.+)\) · (\d+) devices?$/, (m) => `Проводное (${m[1]}) · ${dev(+m[2])}`],
    [/^Wired \((.+)\)$/, 'Проводное ($1)'],
    [/^Wired · (.+)$/, 'Проводное · $1'],
    [/^(.+) radio settings$/, (m) => `Настройки радио ${m[1]}`],
    [/^(.+) Radio$/, 'Радио $1'],
    [/^(.+) · LAN · (.+) · (\d+) devices?$/, (m) => `${m[1]} · LAN · ${m[2]} · ${dev(+m[3])}`],
    [/^(.+): (\d+) Mbps full · in (.+), out (.+)$/, (m) => `${m[1]}: ${m[2]} Мбит/с полный · вход ${m[3]}, выход ${m[4]}`],
    [/^(.+): (\d+) Mbps$/, (m) => `${m[1]}: ${m[2]} Мбит/с`],
    [/^(.+), mesh on standby$/, (m) => `${tr(m[1])}, mesh в резерве`],
    [/^\+(\d+) ms down · \+(\d+) ms up$/, '+$1 мс вниз · +$2 мс вверх'],

    // ---- network events ----
    [/^connected to (.+)$/, 'подключение к $1'],
    [/^disconnected from (.+)$/, 'отключение от $1'],
    [/^tried to join (.+) with the wrong password$/, 'попытка подключиться к $1 с неверным паролем'],
    [/^WiFi (.+) is on$/, 'Wi-Fi $1 включён'],
    [/^WiFi (.+) turned off$/, 'Wi-Fi $1 выключен'],
    [/^Router started \((.+)\)$/, 'Роутер запущен ($1)'],
    [/^Firewall reloaded \((.+)\)$/, 'Брандмауэр перезагружен ($1)'],
    [/^Network (\S+) is up$/, 'Сеть $1 поднята'],
    [/^Assigned (\S+) to$/, 'Назначен $1 для'],
    [/^released (\S+)$/, 'Освобождён $1'],

    // ---- long explanatory sentences ----
    [/^From the router's in-memory log \((\d+) most recent lines per read; older lines drop off as it fills, and it is cleared on reboot\)\. Logins to netui itself are not logged by the router\.$/, 'Из оперативного журнала роутера (последние $1 строк за чтение; старые строки вытесняются по мере заполнения, а при перезагрузке журнал очищается). Входы в сам netui роутер не журналирует.'],
    [/^Only the VPN connection itself(?:, and (\d+) (?:site or address|sites or addresses) that skip the VPN)?( \(kill switch on: nothing else if the VPN drops\))?$/, (m) => {
      let s = 'Только само VPN-подключение';
      if (m[1]) s += `, а также ${P(+m[1], 'сайт или адрес', 'сайта или адреса', 'сайтов или адресов')}, которые идут мимо VPN`;
      if (m[2]) s += ' (kill switch включён: больше ничего, если VPN упадёт)';
      return s;
    }],
    [/^(\d+) port forwards?$/, (m) => P(+m[1], 'проброс порта', 'проброса портов', 'пробросов портов')],
    [/^(\d+) port forwards and this router’s VPN servers?$/, (m) => `${P(+m[1], 'проброс порта', 'проброса портов', 'пробросов портов')} и ${m[0].endsWith('servers') ? 'VPN-серверы этого роутера' : 'VPN-сервер этого роутера'}`],
    [/^While all devices use the VPN, (.+?) cannot be reached from the internet: their answers leave through the VPN, which drops them\. Choose devices instead to keep (.+?) working\.$/, (m) => {
      const what = m[1];
      const many = / and /.test(what) || /^\d+ port forwards$/.test(what) || /servers$/.test(what);
      return `Пока все устройства используют VPN, ${tr(what)} ${many ? 'недоступны' : 'недоступен'} из интернета: ответы на них уходят через VPN, который их отбрасывает. Выберите устройства, чтобы оставить ${m[2] === 'them' ? 'их' : 'его'} в рабочем состоянии.`;
    }],
    [/^(\d+) devices?: (.+)$/, (m) => `${dev(+m[1])}: ${m[2]}`],
    [/^(.+) · (.+) · port (\S+)$/, '$1 · $2 · порт $3'],

    // ---- firewall zones / access map ----
    [/^(.+) to (.+): (Allow|Block|Custom|Not filtered)$/, (m) => `${zone(m[1])} → ${zone(m[2])}: ${verdict[m[3]] ?? m[3]}`],
    [/^(.+) to here: (.+)$/, (m) => `${zone(m[1])} → сюда: ${verdict[m[2]] ?? tr(m[2])}`],
    [/^(.+) → (.+)$/, (m) => `${zone(m[1])} → ${zone(m[2])}`],
    [/^(.+) · Any$/, (m) => `${zone(m[1])} · Любой`],
    [/^(.+) is allowed to start connections to the internet\.$/, (m) => `${zone(m[1])}: разрешено устанавливать соединения с интернетом.`],
    [/^To (.+): (.+)$/, (m) => `К ${zone(m[1])}: ${verdict[m[2]] ?? tr(m[2])}`],
    [/^(.+): (Allow|Block|Custom|Not filtered|Blocked|Everything)$/, (m) => `${zone(m[1])}: ${verdict[m[2]] ?? m[2]}`],

    // ---- misc ----
    [/^OpenWrt (.+) · (.+) free$/, 'OpenWrt $1 · свободно $2'],
  ];
}
