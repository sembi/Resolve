type Connections = Record<string, string>;
export const hasMail = (c: Connections) => !!(c.inbox || c.gmail || c.outlook);
export const hasMessaging = (c: Connections) => !!(hasMail(c) || c.slack);
export function channelConnected(c: Connections, channel: string) {
  if (channel === "AP portal") return !!c.portal;
  if (channel === "Slack") return !!(c.inbox || c.slack);
  return hasMail(c);
}
export const hasConnector = (c: Connections, key: string) =>
  !!c[key] || (!!c.inbox && ["slack", "gmail", "outlook"].includes(key));
export const investigationSources = (vendor: string) =>
  vendor === "relaydesk"
    ? ["stripe", "erp", "contract", "product"]
    : ["stripe", "customer", "contract", "dispatch", "scans", "receipts"];
export function missingEvidence(vendor: string, c: Connections) {
  return investigationSources(vendor).filter((k) => !c[k]);
}
