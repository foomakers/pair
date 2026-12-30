export const FLEET_PROTOCOLS = [1, 2] as const

export type FleetProtocolNegotiation =
  | { readonly protocol: number }
  | { readonly error: 'unsupported-protocol'; readonly supported: readonly number[] }

export function negotiate(
  offered: readonly number[],
  supported: readonly number[],
): FleetProtocolNegotiation {
  const supportedVersions = new Set(supported)
  let protocol: number | undefined
  for (const version of offered) {
    if (supportedVersions.has(version) && (protocol === undefined || version > protocol)) {
      protocol = version
    }
  }
  return protocol === undefined ? { error: 'unsupported-protocol', supported } : { protocol }
}
