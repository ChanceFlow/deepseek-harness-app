import Foundation
import Network

/**
 * Reports the default network becoming available, so the client reconnects the
 * mux WebSocket instead of waiting out its backoff.
 *
 * `NWPathMonitor` reports the current path whenever it changes. The first
 * callback is the baseline — current connectivity, not a transition — so only
 * an unsatisfied → satisfied edge, or a change of the active interface, emits.
 * That is the same "announced network" rule the Android side implements, and
 * the reason a Wi-Fi/cellular handover reconnects even though the path never
 * became unsatisfied.
 */
final class DshNetworkMonitor {
  private let onAvailable: () -> Void
  private let queue = DispatchQueue(label: "dsh.network-monitor")
  private var monitor: NWPathMonitor?
  private var hasBaseline = false
  private var wasSatisfied = false
  private var lastInterface: NWInterface.InterfaceType?

  init(onAvailable: @escaping () -> Void) {
    self.onAvailable = onAvailable
  }

  func start() {
    queue.async {
      guard self.monitor == nil else {
        return
      }
      let monitor = NWPathMonitor()
      self.monitor = monitor
      monitor.pathUpdateHandler = { [weak self] path in
        self?.handle(path)
      }
      monitor.start(queue: self.queue)
    }
  }

  func stop() {
    queue.async {
      self.monitor?.cancel()
      self.monitor = nil
      self.hasBaseline = false
      self.wasSatisfied = false
      self.lastInterface = nil
    }
  }

  private func handle(_ path: NWPath) {
    let satisfied = path.status == .satisfied
    let interface = Self.interface(of: path)
    defer {
      wasSatisfied = satisfied
      lastInterface = interface
    }
    guard hasBaseline else {
      hasBaseline = true
      return
    }
    if satisfied && (!wasSatisfied || interface != lastInterface) {
      DispatchQueue.main.async {
        self.onAvailable()
      }
    }
  }

  private static func interface(of path: NWPath) -> NWInterface.InterfaceType? {
    let candidates: [NWInterface.InterfaceType] = [.wifi, .cellular, .wiredEthernet, .other]
    for candidate in candidates where path.usesInterfaceType(candidate) {
      return candidate
    }
    return nil
  }
}
