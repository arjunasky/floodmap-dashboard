// ============================================================
// FIREBASE CONFIG
// ============================================================

const firebaseConfig = {
  apiKey: "AIzaSyDRKonUsNlIrFpqofnPDUfSY3sptuBbE6o",
  authDomain: "geo-flood-5cfc6.firebaseapp.com",
  databaseURL: "https://geo-flood-5cfc6-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "geo-flood-5cfc6",
  storageBucket: "geo-flood-5cfc6.firebasestorage.app",
  messagingSenderId: "139914213706",
  appId: "1:139914213706:web:22ef534f45fa86245a69b3"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.database();

// ============================================================
// LISTENERS
// ============================================================

function onFloodPoints(callback) {
  db.ref('flood_points').on('value', (snap) => callback(snap.val() || {}));
}

function onCurrentReading(callback) {
  db.ref('current_reading').on('value', (snap) => callback(snap.val() || {}));
}

function onRoadEvents(callback) {
  db.ref('road_events').on('value', (snap) => callback(snap.val() || {}));
}

function onSystemStatus(callback) {
  db.ref('system_status').on('value', (snap) => callback(snap.val() || {}));
}

function clearFloodPoints() {
  return db.ref('flood_points').remove();
}

function clearRoadEvents() {
  return db.ref('road_events').remove();
}

function clearCurrentReading() {
  return db.ref('current_reading').remove();
}

// ============================================================
// FITUR HAPUS DATA INDIVIDU
// ============================================================
function deleteSensorLog(key) {
  return db.ref('sensor_logs/' + key).remove();
}

function deleteRoadEvent(key) {
  return db.ref('road_events/' + key).remove();
}

// 🔧 FITUR HAPUS MASSAL BERDASARKAN SEGMEN (AUTO-DELETE)
function deleteFloodPointsBySegment(segmentIds) {
    const promises = segmentIds.map(id => {
        if(id === 'unknown' || id === '') return Promise.resolve();
        return db.ref('flood_points').orderByChild('segment_id').equalTo(id).once('value')
            .then(snapshot => {
                const updates = {};
                snapshot.forEach(child => { updates[child.key] = null; });
                return db.ref('flood_points').update(updates);
            });
    });
    return Promise.all(promises);
}

// ============================================================
// CONNECTION STATUS
// ============================================================

db.ref('.info/connected').on('value', (snap) => {
  const connected = snap.val();
  const el = document.getElementById('connStatus');
  if (el) {
      el.innerHTML = connected
          ? '<i class="ti ti-wifi" style="color:#22c55e;"></i> Firebase OK'
          : '<i class="ti ti-wifi-off" style="color:#ef4444;"></i> Terputus';
  }
  console.log('🔥 Firebase:', connected ? 'TERHUBUNG' : 'TERPUTUS');
});

// ============================================================
// SENSOR LOGS LISTENER
// ============================================================
function onSensorLogs(callback) {
  db.ref('sensor_logs').limitToLast(1000).on('value', (snap) => {
      callback(snap.val() || {});
  });
}

function onSensorLogsOnce(callback) {
  db.ref('sensor_logs').limitToLast(1000).once('value').then((snap) => {
      callback(snap.val() || {});
  });
}

// Ambil SEMUA sensor_logs tanpa limit.
// Dipakai khusus untuk ekspor (CSV/JSON/Excel) agar data penelitian lengkap,
// sementara tampilan tabel tetap dibatasi 1000 log terbaru agar halaman ringan.
function fetchAllSensorLogs() {
  return db.ref('sensor_logs').once('value').then((snap) => snap.val() || {});
}

console.log('✅ firebase-config.js loaded');