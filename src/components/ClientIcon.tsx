import type { JSX } from 'preact';
import { clientKind, isOffline, type Client } from '../model/clients';
import type { DeviceKind } from '../lib/oui';
import {
  IconBlock,
  IconCamera,
  IconChip,
  IconClients,
  IconEthernet,
  IconGamepad,
  IconLaptop,
  IconPhone,
  IconPrinter,
  IconRouter,
  IconServer,
  IconSpeaker,
  IconTv,
  IconWifi,
} from './icons';

const KIND_ICON: Record<DeviceKind, (p: { size?: number; class?: string }) => JSX.Element> = {
  phone: IconPhone,
  computer: IconLaptop,
  tv: IconTv,
  console: IconGamepad,
  speaker: IconSpeaker,
  iot: IconChip,
  camera: IconCamera,
  printer: IconPrinter,
  network: IconRouter,
  nas: IconServer,
};

/** What kind of device a client is (phone, TV, ...), else how it connects. */
export function ClientIcon({ c, size = 16 }: { c: Client; size?: number }) {
  if (c.block?.enabled) return <IconBlock size={size} class="text-bad" />;
  const kind = clientKind(c);
  const Icon = kind ? KIND_ICON[kind] : c.wireless ? IconWifi : c.wired ? IconEthernet : IconClients;
  return <Icon size={size} class={c.wireless ? 'text-accent' : isOffline(c) ? 'text-faint' : 'text-muted'} />;
}
