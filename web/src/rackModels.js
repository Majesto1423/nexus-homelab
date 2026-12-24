// Port groups are in port order; ports are numbered across groups starting at 0.

const P = (type, count, opts = {}) => ({ type, count, rows: count > 12 ? 2 : 1, ...opts });

const UNIFI = '#e4e7eb';
const BLACK = '#1c1f24';
const GRAPHITE = '#2a2e35';
const STEEL = '#33373e';
const MIKROTIK = '#d3d7dc';
const OMADA = '#2e3238';
const DELL = '#1b1d21';
const HPE = '#2b2d31';
const SUPERMICRO = '#26282c';
const SYNOLOGY = '#2c2e33';
const QNAP = '#1f2125';

export const MODEL_GROUPS = [
  {
    name: 'UniFi',
    models: [
      { key: 'udm-pro', name: 'Dream Machine Pro', kind: 'router', height: 1, color: UNIFI, display: true, bays: 1,
        groups: [P('rj45', 8, { rows: 2, label: 'LAN' }), P('rj45', 1, { label: 'WAN' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'udm-se', name: 'Dream Machine SE', kind: 'router', height: 1, color: UNIFI, display: true, bays: 1,
        groups: [P('rj45', 8, { rows: 2, label: 'LAN' }), P('rj45', 1, { label: 'WAN' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'udm-pro-max', name: 'Dream Machine Pro Max', kind: 'router', height: 1, color: UNIFI, display: true, bays: 2,
        groups: [P('rj45', 8, { rows: 2, label: 'LAN' }), P('rj45', 1, { label: 'WAN' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'usw-pro-24-poe', name: 'USW Pro 24 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'usw-pro-48-poe', name: 'USW Pro 48 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'usw-pro-max-16-poe', name: 'USW Pro Max 16 PoE', kind: 'switch', height: 1, color: UNIFI, display: true,
        groups: [P('rj45', 16), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'usw-pro-max-24-poe', name: 'USW Pro Max 24 PoE', kind: 'switch', height: 1, color: UNIFI, display: true,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'usw-pro-max-48-poe', name: 'USW Pro Max 48 PoE', kind: 'switch', height: 1, color: UNIFI, display: true,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'usw-pro-hd-24', name: 'USW Pro HD 24', kind: 'switch', height: 1, color: UNIFI, display: true,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'usw-16-poe', name: 'USW 16 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 16), P('sfp', 2, { label: 'SFP' })] },
      { key: 'usw-24-poe', name: 'USW 24 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP' })] },
      { key: 'usw-48-poe', name: 'USW 48 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'usw-enterprise-24-poe', name: 'USW Enterprise 24 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'usw-enterprise-48-poe', name: 'USW Enterprise 48 PoE', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'usw-enterprisexg-24', name: 'USW EnterpriseXG 24', kind: 'switch', height: 1, color: UNIFI, display: true,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP28' })] },
      { key: 'usw-aggregation', name: 'USW Aggregation', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('sfp', 8, { label: 'SFP+' })] },
      { key: 'usw-pro-aggregation', name: 'USW Pro Aggregation', kind: 'switch', height: 1, color: UNIFI,
        groups: [P('sfp', 28, { label: 'SFP+' }), P('sfp', 4, { rows: 2, label: 'SFP28' })] },
      { key: 'unvr', name: 'UniFi NVR', kind: 'nas', height: 1, color: UNIFI, bays: 4,
        groups: [P('rj45', 1, { label: 'LAN' }), P('sfp', 1, { label: 'SFP+' })] },
      { key: 'unvr-pro', name: 'UniFi NVR Pro', kind: 'nas', height: 2, color: UNIFI, bays: 7, display: true,
        groups: [P('rj45', 1, { label: 'LAN' }), P('sfp', 1, { label: 'SFP+' })] },
      { key: 'unifi-patch-24', name: 'UniFi Patch Panel 24', kind: 'patchpanel', height: 1, color: UNIFI,
        groups: [P('keystone', 24, { rows: 1 })] },
      { key: 'usp-pdu-pro', name: 'SmartPower PDU Pro', kind: 'pdu', height: 1, color: UNIFI, outlets: 8, display: true,
        groups: [P('rj45', 1, { label: 'LAN' })] },
      { key: 'unifi-ups-2u', name: 'UniFi UPS 2U', kind: 'ups', height: 2, color: UNIFI, display: true,
        groups: [P('rj45', 1, { label: 'LAN' })] },
    ],
  },
  {
    name: 'MikroTik',
    models: [
      { key: 'crs326-24g-2s', name: 'CRS326-24G-2S+RM', kind: 'switch', height: 1, color: MIKROTIK,
        groups: [P('rj45', 24), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'crs328-24p-4s', name: 'CRS328-24P-4S+RM', kind: 'switch', height: 1, color: MIKROTIK,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'crs354-48g', name: 'CRS354-48G-4S+2Q+RM', kind: 'switch', height: 1, color: MIKROTIK,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP+' }), P('qsfp', 2, { rows: 2, label: 'QSFP+' })] },
      { key: 'crs317-1g-16s', name: 'CRS317-1G-16S+RM', kind: 'switch', height: 1, color: MIKROTIK,
        groups: [P('rj45', 1, { label: 'MGMT' }), P('sfp', 16, { label: 'SFP+' })] },
      { key: 'crs326-24s-2q', name: 'CRS326-24S+2Q+RM', kind: 'switch', height: 1, color: MIKROTIK,
        groups: [P('sfp', 24, { label: 'SFP+' }), P('qsfp', 2, { rows: 2, label: 'QSFP+' })] },
      { key: 'ccr2004-16g-2s', name: 'CCR2004-16G-2S+', kind: 'router', height: 1, color: GRAPHITE, display: true,
        groups: [P('rj45', 16), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'ccr2116-12g-4s', name: 'CCR2116-12G-4S+', kind: 'router', height: 1, color: GRAPHITE, display: true,
        groups: [P('rj45', 12, { rows: 2 }), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
    ],
  },
  {
    name: 'TP-Link Omada',
    models: [
      { key: 'tl-sg3428', name: 'TL-SG3428', kind: 'switch', height: 1, color: OMADA,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'tl-sg3428x', name: 'TL-SG3428X', kind: 'switch', height: 1, color: OMADA,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'tl-sg3428xmp', name: 'TL-SG3428XMP (PoE+)', kind: 'switch', height: 1, color: OMADA,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'tl-sg3452p', name: 'TL-SG3452P', kind: 'switch', height: 1, color: OMADA,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'tl-sx3008f', name: 'TL-SX3008F', kind: 'switch', height: 1, color: OMADA,
        groups: [P('sfp', 8, { label: 'SFP+' })] },
      { key: 'er8411', name: 'ER8411 VPN-Router', kind: 'router', height: 1, color: OMADA,
        groups: [P('rj45', 8, { rows: 2 }), P('sfp', 2, { label: 'SFP+' })] },
    ],
  },
  {
    name: 'Netzwerk',
    models: [
      { key: 'patch-24', name: 'Patchpanel 24 Port', kind: 'patchpanel', height: 1, color: BLACK,
        groups: [P('keystone', 24, { rows: 1 })] },
      { key: 'patch-24-cat6a', name: 'Patchpanel 24 Port Cat6A (geschirmt)', kind: 'patchpanel', height: 1, color: STEEL,
        groups: [P('keystone', 24, { rows: 1 })] },
      { key: 'patch-48', name: 'Patchpanel 48 Port', kind: 'patchpanel', height: 1, color: BLACK,
        groups: [P('keystone', 48)] },
      { key: 'patch-12', name: 'Keystone-Panel 12 Port', kind: 'patchpanel', height: 1, color: BLACK,
        groups: [P('keystone', 12)] },
      { key: 'fiber-panel-12', name: 'LWL-Panel 12× LC-Duplex', kind: 'patchpanel', height: 1, color: BLACK,
        groups: [P('lc', 12, { rows: 1 })] },
      { key: 'fiber-panel-24', name: 'LWL-Panel 24× LC-Duplex', kind: 'patchpanel', height: 1, color: BLACK,
        groups: [P('lc', 24)] },
      { key: 'switch-8', name: 'Switch 8 Port', kind: 'switch', height: 1, color: STEEL,
        groups: [P('rj45', 8)] },
      { key: 'switch-16', name: 'Switch 16 Port', kind: 'switch', height: 1, color: STEEL,
        groups: [P('rj45', 16), P('sfp', 2, { label: 'SFP' })] },
      { key: 'switch-24', name: 'Switch 24 Port', kind: 'switch', height: 1, color: STEEL,
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'switch-48', name: 'Switch 48 Port', kind: 'switch', height: 1, color: STEEL,
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP+' })] },
      { key: 'switch-10g-12', name: 'Switch 10G 12 Port (SFP+)', kind: 'switch', height: 1, color: STEEL,
        groups: [P('sfp', 12, { label: 'SFP+' })] },
      { key: 'cisco-2960x-24', name: 'Cisco Catalyst 2960-X 24', kind: 'switch', height: 1, color: '#3b4652',
        groups: [P('rj45', 24), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'cisco-2960x-48', name: 'Cisco Catalyst 2960-X 48', kind: 'switch', height: 1, color: '#3b4652',
        groups: [P('rj45', 48), P('sfp', 4, { rows: 2, label: 'SFP' })] },
      { key: 'firewall-1u', name: 'Firewall / Router 1U', kind: 'firewall', height: 1, color: GRAPHITE,
        groups: [P('rj45', 6, { label: 'Port' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'opnsense-1u', name: 'OPNsense-/pfSense-Appliance 1U', kind: 'firewall', height: 1, color: BLACK,
        groups: [P('rj45', 4, { label: 'igc' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'modem', name: 'Modem / Fritz!Box (Fachboden)', kind: 'router', height: 2, color: BLACK, shelf: true, face: 'modem',
        groups: [P('rj45', 4, { label: 'LAN' }), P('rj45', 1, { label: 'WAN' })] },
      { key: 'ont-shelf', name: 'Glasfaser-Modem / ONT (Fachboden)', kind: 'router', height: 1, color: BLACK, shelf: true, face: 'modem',
        groups: [P('lc', 1, { label: 'Glasfaser' }), P('rj45', 1, { label: 'LAN' })] },
      { key: 'kvm-8', name: 'KVM-Switch 8 Port (Cat5)', kind: 'other', height: 1, color: BLACK, face: 'kvm',
        groups: [P('rj45', 8, { label: 'PC' })] },
      { key: 'ip-kvm-1u', name: 'IP-KVM 1U (z. B. PiKVM)', kind: 'other', height: 1, color: GRAPHITE, face: 'kvm', display: true,
        groups: [P('rj45', 1, { label: 'LAN' })] },
    ],
  },
  {
    name: 'Server',
    models: [
      { key: 'server-1u', name: 'Server 1U', kind: 'server', height: 1, color: GRAPHITE, bays: 4, full_depth: true,
        groups: [P('rj45', 2, { label: 'NIC' }), P('rj45', 1, { label: 'IPMI' })] },
      { key: 'server-2u', name: 'Server 2U', kind: 'server', height: 2, color: GRAPHITE, bays: 8, full_depth: true,
        groups: [P('rj45', 4, { rows: 2, label: 'NIC' }), P('rj45', 1, { label: 'IPMI' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'server-4u', name: 'Server 4U (Storage)', kind: 'server', height: 4, color: GRAPHITE, bays: 12, full_depth: true,
        groups: [P('rj45', 2, { label: 'NIC' }), P('rj45', 1, { label: 'IPMI' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'dell-r630', name: 'Dell PowerEdge R630', kind: 'server', height: 1, color: DELL, bays: 10, sff: true, full_depth: true,
        groups: [P('rj45', 4, { label: 'NIC' }), P('rj45', 1, { label: 'iDRAC' })] },
      { key: 'dell-r640', name: 'Dell PowerEdge R640', kind: 'server', height: 1, color: DELL, bays: 10, sff: true, full_depth: true,
        groups: [P('rj45', 4, { label: 'NIC' }), P('rj45', 1, { label: 'iDRAC' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'dell-r730', name: 'Dell PowerEdge R730', kind: 'server', height: 2, color: DELL, bays: 8, full_depth: true,
        groups: [P('rj45', 4, { rows: 2, label: 'NIC' }), P('rj45', 1, { label: 'iDRAC' })] },
      { key: 'dell-r730xd', name: 'Dell PowerEdge R730xd', kind: 'server', height: 2, color: DELL, bays: 12, bayGrid: [4, 3], full_depth: true,
        groups: [P('rj45', 4, { rows: 2, label: 'NIC' }), P('rj45', 1, { label: 'iDRAC' })] },
      { key: 'dell-r740', name: 'Dell PowerEdge R740', kind: 'server', height: 2, color: DELL, bays: 8, full_depth: true,
        groups: [P('rj45', 4, { rows: 2, label: 'NIC' }), P('rj45', 1, { label: 'iDRAC' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'hpe-dl360-g10', name: 'HPE ProLiant DL360 Gen10', kind: 'server', height: 1, color: HPE, bays: 8, sff: true, full_depth: true,
        groups: [P('rj45', 4, { label: 'NIC' }), P('rj45', 1, { label: 'iLO' })] },
      { key: 'hpe-dl380-g10', name: 'HPE ProLiant DL380 Gen10', kind: 'server', height: 2, color: HPE, bays: 12, bayGrid: [4, 3], full_depth: true,
        groups: [P('rj45', 4, { rows: 2, label: 'NIC' }), P('rj45', 1, { label: 'iLO' })] },
      { key: 'supermicro-1u', name: 'Supermicro 1U (4× 3,5")', kind: 'server', height: 1, color: SUPERMICRO, bays: 4, full_depth: true,
        groups: [P('rj45', 2, { label: 'LAN' }), P('rj45', 1, { label: 'IPMI' })] },
      { key: 'supermicro-2u-12', name: 'Supermicro 2U (12× 3,5")', kind: 'server', height: 2, color: SUPERMICRO, bays: 12, bayGrid: [4, 3], full_depth: true,
        groups: [P('rj45', 2, { label: 'LAN' }), P('rj45', 1, { label: 'IPMI' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'case-2u', name: 'Servergehäuse 2U (ATX)', kind: 'server', height: 2, color: BLACK, face: 'case', full_depth: true,
        groups: [P('rj45', 1, { label: 'LAN' })] },
      { key: 'case-4u', name: 'Servergehäuse 4U (ATX)', kind: 'server', height: 4, color: BLACK, face: 'case', full_depth: true,
        groups: [P('rj45', 2, { label: 'LAN' })] },
      { key: 'minipc-shelf', name: 'Mini-PCs (Fachboden)', kind: 'server', height: 2, color: BLACK, shelf: true, face: 'minipc',
        groups: [P('rj45', 3, { label: 'Node' })] },
      { key: 'minipc-1u-2', name: 'Mini-PC-Einschub 1U (2×)', kind: 'server', height: 1, color: BLACK, shelf: true, face: 'minipc',
        groups: [P('rj45', 2, { label: 'Node' })] },
      { key: 'tiny-2u-4', name: 'Tiny-PC-Einschub 2U (4×)', kind: 'server', height: 2, color: BLACK, shelf: true, face: 'minipc',
        groups: [P('rj45', 4, { label: 'Node' })] },
      { key: 'rpi-rack', name: 'Raspberry-Pi-Einschub (4×)', kind: 'server', height: 1, color: BLACK, face: 'pi',
        groups: [P('rj45', 4, { label: 'Pi' })] },
      { key: 'rpi-rack-5', name: 'Raspberry-Pi-Einschub (5×)', kind: 'server', height: 1, color: BLACK, face: 'pi',
        groups: [P('rj45', 5, { label: 'Pi' })] },
    ],
  },
  {
    name: 'Speicher',
    models: [
      { key: 'nas-1u', name: 'NAS 1U (4 Schächte)', kind: 'nas', height: 1, color: STEEL, bays: 4,
        groups: [P('rj45', 2, { label: 'LAN' })] },
      { key: 'nas-2u', name: 'NAS 2U (8 Schächte)', kind: 'nas', height: 2, color: STEEL, bays: 8,
        groups: [P('rj45', 4, { rows: 2, label: 'LAN' }), P('sfp', 2, { label: 'SFP+' })] },
      { key: 'syn-rs822', name: 'Synology RS822+', kind: 'nas', height: 1, color: SYNOLOGY, bays: 4,
        groups: [P('rj45', 4, { label: 'LAN' })] },
      { key: 'syn-rs1221', name: 'Synology RS1221+', kind: 'nas', height: 2, color: SYNOLOGY, bays: 8,
        groups: [P('rj45', 4, { rows: 2, label: 'LAN' })] },
      { key: 'syn-rs2423', name: 'Synology RS2423+', kind: 'nas', height: 2, color: SYNOLOGY, bays: 12, bayGrid: [4, 3],
        groups: [P('rj45', 2, { label: 'LAN' }), P('rj45', 1, { label: '10GbE' })] },
      { key: 'qnap-ts464u', name: 'QNAP TS-464U', kind: 'nas', height: 1, color: QNAP, bays: 4, display: true,
        groups: [P('rj45', 2, { label: '2.5GbE' })] },
      { key: 'qnap-ts873au', name: 'QNAP TS-873AU', kind: 'nas', height: 2, color: QNAP, bays: 8, display: true,
        groups: [P('rj45', 4, { rows: 2, label: 'LAN' })] },
      { key: 'jbod-4u-24', name: 'Disk-Shelf 4U (24× 3,5")', kind: 'nas', height: 4, color: GRAPHITE, bays: 24, bayGrid: [6, 4], full_depth: true,
        groups: [P('qsfp', 2, { rows: 2, label: 'SAS' })] },
    ],
  },
  {
    name: 'Strom',
    models: [
      { key: 'ups-1u', name: 'USV 1U', kind: 'ups', height: 1, color: BLACK, display: true, groups: [P('rj45', 1, { label: 'Netzwerk' })] },
      { key: 'ups-2u', name: 'USV 2U', kind: 'ups', height: 2, color: BLACK, display: true, groups: [P('rj45', 1, { label: 'Netzwerk' })] },
      { key: 'apc-smt1500-2u', name: 'APC Smart-UPS 1500 2U', kind: 'ups', height: 2, color: BLACK, display: true,
        groups: [P('rj45', 1, { label: 'Netzwerk' })] },
      { key: 'eaton-5px-2u', name: 'Eaton 5PX 1500 2U', kind: 'ups', height: 2, color: GRAPHITE, display: true,
        groups: [P('rj45', 1, { label: 'Netzwerk' })] },
      { key: 'pdu-1u', name: 'Steckdosenleiste 1U', kind: 'pdu', height: 1, color: BLACK, outlets: 8, groups: [] },
      { key: 'pdu-1u-9', name: 'Steckdosenleiste 1U 9-fach (Überspannungsschutz)', kind: 'pdu', height: 1, color: BLACK, outlets: 9, groups: [] },
      { key: 'pdu-c13-8', name: 'PDU 8× C13 (Kaltgeräte)', kind: 'pdu', height: 1, color: BLACK, outlets: 8, outletType: 'c13', groups: [] },
      { key: 'pdu-switched-8', name: 'Schaltbare PDU 8-fach (Netzwerk)', kind: 'pdu', height: 1, color: GRAPHITE, outlets: 8, switched: true, display: true,
        groups: [P('rj45', 1, { label: 'LAN' })] },
    ],
  },
  {
    name: 'Zubehör',
    models: [
      { key: 'brush-1u', name: 'Bürstenleiste 1U', kind: 'other', height: 1, color: BLACK, brush: true, face: 'brush', groups: [] },
      { key: 'cable-mgmt-1u', name: 'Kabelführung 1U', kind: 'other', height: 1, color: BLACK, rings: 5, face: 'rings', groups: [] },
      { key: 'cable-mgmt-2u', name: 'Kabelführung 2U', kind: 'other', height: 2, color: BLACK, rings: 5, face: 'rings', groups: [] },
      { key: 'fan-1u', name: 'Lüftereinschub 1U (4 Lüfter)', kind: 'other', height: 1, color: BLACK, fans: 4, face: 'fans', groups: [] },
      { key: 'drawer-1u', name: 'Schublade 1U', kind: 'other', height: 1, color: BLACK, face: 'drawer', groups: [] },
      { key: 'drawer-2u', name: 'Schublade 2U', kind: 'other', height: 2, color: BLACK, face: 'drawer', groups: [] },
      { key: 'console-1u', name: 'KVM-Konsole 1U (Monitor-Schublade)', kind: 'other', height: 1, color: GRAPHITE, face: 'console', groups: [] },
      { key: 'shelf-1u', name: 'Fachboden 1U', kind: 'shelf', height: 1, color: BLACK, groups: [] },
      { key: 'shelf-2u', name: 'Fachboden 2U', kind: 'shelf', height: 2, color: BLACK, groups: [] },
      { key: 'blank-1u', name: 'Blindblende 1U', kind: 'blank', height: 1, color: BLACK, groups: [] },
      { key: 'blank-2u', name: 'Blindblende 2U', kind: 'blank', height: 2, color: BLACK, groups: [] },
      { key: 'blank-vent-1u', name: 'Blindblende belüftet 1U', kind: 'blank', height: 1, color: BLACK, face: 'ventblank', groups: [] },
    ],
  },
];

// Colours the old rack design stored as defaults. Devices still carrying one of them get the new
// finish of their model or kind; a colour the user picked on purpose is kept.
export const LEGACY_COLORS = new Set([
  '#d9dde3', '#1f2329', '#2a2f36', '#334155', '#7f1d1d', '#57534e', '#1e3a8a', '#065f46', '#3f3f46', '#9f1239',
  '#27272a', '#18181b', '#2f3542', '#2563eb', '#0e7490', '#475569', '#7c3aed', '#b91c1c', '#047857', '#a16207',
  '#9a3412', '#4b5563',
]);

export const MODELS = Object.fromEntries(MODEL_GROUPS.flatMap((g) => g.models.map((m) => [m.key, { ...m, vendor: g.name }])));

export const DEFAULT_PORTS = { switch: 24, patchpanel: 24, router: 5, firewall: 6, server: 2, nas: 2 };

export function portGroups(device) {
  const model = MODELS[device.model];
  if (model) return model.groups;
  const n = device.port_count ?? DEFAULT_PORTS[device.kind] ?? 0;
  if (!n) return [];
  return [P(device.kind === 'patchpanel' ? 'keystone' : 'rj45', n)];
}

export function portList(device) {
  const out = [];
  for (const g of portGroups(device)) {
    for (let i = 0; i < g.count; i++) {
      const label = g.label ? (g.count > 1 ? `${g.label} ${i + 1}` : g.label) : String(out.length + 1);
      out.push({ index: out.length, type: g.type, label });
    }
  }
  return out;
}

export function isLight(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160;
}

export const CABLE_COLORS = [
  ['#3b82f6', 'Blau'], ['#22c55e', 'Grün'], ['#eab308', 'Gelb'], ['#f97316', 'Orange'], ['#ef4444', 'Rot'],
  ['#a855f7', 'Lila'], ['#ec4899', 'Pink'], ['#e2e8f0', 'Weiß'], ['#64748b', 'Grau'], ['#0f172a', 'Schwarz'],
];
