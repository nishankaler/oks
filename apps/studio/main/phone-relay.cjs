const { Duplex } = require('node:stream')

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const frameBytes = 48 * 1024
const maxIncoming = 512 * 1024
// TLS can hand a complete response to writev before waiting for drain.
// Allow an 8 MiB Phone attachment plus base64 and TLS overhead.
const maxOutgoing = 12 * 1024 * 1024
const maxPeers = 4
const maxStreams = 8

// A byte stream for the existing Phone TLS server. The relay has no address,
// port, HTTP parser, credential, or authority to approve a phone.
class PhoneStream extends Duplex {
  constructor(send, id, release) {
    super({ highWaterMark: frameBytes, allowHalfOpen: false })
    this.id = id
    this.release = release
    this.send = send
    this.incoming = 0
    this.outgoing = 0
    this.pending = Promise.resolve()
    this.idle = setTimeout(() => this.destroy(), 90000).unref()
  }
  ready() {
    this.pending = this.pending.then(() => this.deliver('ready:' + this.id))
    this.pending.catch(() => this.destroy())
  }
  async deliver(frame, terminal = false) {
    if (this.destroyed && !terminal) return
    let timer
    try {
      const accepted = await Promise.race([
        this.send(frame),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Phone relay timed out.')), 15000).unref()
        }),
      ])
      if (accepted === false) throw Error('Phone relay stopped.')
      if (!this.destroyed) this.idle.refresh()
    } finally {
      clearTimeout(timer)
    }
  }
  _read() {}
  receive(frame, id) {
    const prefix = 'data:' + id + ':' + this.incoming + ':'
    if (!frame.startsWith(prefix) || frame.length > prefix.length + frameBytes * 4 / 3) return false
    const encoded = frame.slice(prefix.length)
    // Buffer accepts URL-safe, unpadded and whitespace-containing encodings too.
    const bytes = Buffer.from(encoded, 'base64')
    if (!bytes.length || bytes.toString('base64') !== encoded ||
        this.readableLength + bytes.length > maxIncoming) return false
    this.incoming++
    this.idle.refresh()
    this.push(bytes)
    return true
  }
  write(chunk, encoding, callback) {
    // Gather adjacent TLS records in the same tick. Backpressure is still
    // released only when every frame of the write has been acknowledged.
    if (this.writableLength + chunk.length > maxOutgoing) this.destroy()
    if (!this.destroyed && !this.writableCorked && !this.writableLength) {
      this.cork()
      queueMicrotask(() => this.uncork())
    }
    return super.write(chunk, encoding, callback)
  }
  _write(chunk, encoding, done) {
    this._writev([{ chunk }], done)
  }
  _writev(chunks, done) {
    this.pending = this.pending.then(async () => {
      const buffer = Buffer.allocUnsafe(frameBytes)
      let used = 0
      for (const { chunk } of chunks) {
        for (let offset = 0; offset < chunk.length;) {
          if (this.destroyed) return
          const length = chunk.copy(buffer, used, offset)
          used += length
          offset += length
          if (used === frameBytes) {
            await this.dataFrame(buffer)
            used = 0
          }
        }
      }
      if (used) await this.dataFrame(buffer.subarray(0, used))
    })
    this.pending.then(() => done(), () => {
      this.destroy()
      done()
    })
  }
  dataFrame(bytes) {
    return this.deliver('data:' + this.id + ':' + this.outgoing++ + ':' + bytes.toString('base64'))
  }
  _final(done) {
    done()
    this.destroy()
  }
  _destroy(error, done) {
    clearTimeout(this.idle)
    // Reserve the ID until all outstanding sends have settled. A delayed
    // data/end frame from this stream must not affect a replacement.
    this.pending
      .then(() => this.peerClosed ? undefined : this.deliver('end:' + this.id, true))
      .then(this.release, this.release)
    done(error)
  }
}

// Only the transport supplies the authenticated peer. Connection IDs are
// scoped to that peer, including end, malformed input and sequence failures.
class PhoneRelay {
  constructor({ send, accept }) {
    this.send = send
    this.accept = accept
    this.peers = new Map()
  }
  receive(peer, frame) {
    if (this.closed || typeof peer !== 'string' || peer.length !== 36 || !uuid.test(peer) ||
        typeof frame !== 'string') return false
    const offset = frame.slice(0, 8).indexOf(':') + 1
    if (!offset) return false
    const id = frame.slice(offset, offset + 36)
    if (!uuid.test(id) || (frame.length > offset + 36 && frame[offset + 36] !== ':')) return false
    const owner = peer.toLowerCase()
    const key = id.toLowerCase()
    const streams = this.peers.get(owner) || new Map()
    const stream = streams.get(key)
    if (stream) {
      if (stream.destroyed) return false
      if (frame === 'end:' + id) {
        stream.peerClosed = true
        stream.destroy()
        return true
      }
      if (stream.receive(frame, id)) return true
      stream.destroy()
      return false
    }
    if (frame !== 'open:' + id || streams.size >= maxStreams ||
        (!streams.size && this.peers.size >= maxPeers)) return false
    const socket = new PhoneStream((value) => this.send(peer, value), id, () => {
      streams.delete(key)
      if (!streams.size) this.peers.delete(owner)
    })
    this.peers.set(owner, streams)
    streams.set(key, socket)
    try {
      this.accept(socket)
      if (socket.destroyed) return false
      socket.ready()
      return true
    } catch {
      socket.destroy()
      return false
    }
  }
  close() {
    this.closed = true
    for (const streams of this.peers.values())
      for (const socket of streams.values()) socket.destroy()
    this.peers.clear()
  }
}

module.exports = { PhoneRelay }
