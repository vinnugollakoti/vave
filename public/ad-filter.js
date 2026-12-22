// Only dedicated ad-network hosts. Keep player, CDN and shared Google services
// out of this list. Android and the optional desktop helper use the same data.
const VaveAds = (() => {
  const domains = `
    adform.net
    adnxs.com
    adroll.com
    ads.yahoo.com
    adsrvr.org
    advertising.com
    amazon-adsystem.com
    casalemedia.com
    criteo.com
    criteo.net
    demdex.net
    media.net
    mgid.com
    openx.net
    outbrain.com
    popads.net
    popcash.net
    pubmatic.com
    revcontent.com
    rubiconproject.com
    smartadserver.com
    taboola.com
    teads.tv
    yieldmo.com
    zemanta.com
  `
    .trim()
    .split(/\s+/)
  const hosts = new Set(domains)
  function matches(url) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
    let host = url.hostname.toLowerCase().replace(/\.$/, '')
    while (host.includes('.')) {
      if (hosts.has(host)) return true
      host = host.slice(host.indexOf('.') + 1)
    }
    return false
  }
  return { domains, matches }
})()
