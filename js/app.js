// ============================================================
// APP.JS — Main Application Logic (FINAL v25 - Search Bar Filter)
// ============================================================

const APP = {
    thresholdSiaga: 10,
    thresholdBahaya: 20,
    thresholdImu: 0.30
};

// ============================================================
// KONSTANTA GLOBAL
// ============================================================
const DRY_THRESHOLD = 3.0;   // < 3 cm = KERING

// ============================================================
// VARIABEL GLOBAL
// ============================================================
let currentAllData = [];
let currentVehicleData = [];
let currentFloodData = [];
let currentOffRoadData = [];
let currentFloodSegments = [];
let currentEvents = {};

// Filter tanggal (peta + Riwayat Genangan). 'all' = semua tanggal, atau 'YYYY-MM-DD' (WITA).
let selectedDay = 'all';

// Sensor Logs
let currentLogsData = [];
let filteredLogsData = [];

// Timers
let currentReadingTimer = null;
let deviceStatusTimer = null;
const READING_TIMEOUT_MS = 8000;
const DEVICE_TIMEOUT_MS  = 20000;

// Firebase connection
let firebaseConnected = true;

// ============================================================
// INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
    console.log('🚀 FloodMap Makassar dimulai...');

    if (typeof db !== 'undefined') {
        db.ref('.info/connected').on('value', (snap) => {
            firebaseConnected = snap.val() === true;
            console.log('🔥 Firebase connection:', firebaseConnected);
        });
    }

    initMap();
    setupNavigation();
    setupSettings();
    setupMapFilters();
    setupAdminPanel();
    setupLegendToggle();
    setupSensorLogsHandlers();
    setupHistoryHandlers(); // 🔧 Inisialisasi Search Bar Riwayat
    setupDayFilterHandlers(); // 📅 Filter tanggal (peta + riwayat)

    // ============================================================
    // LISTENER: FLOOD POINTS
    // ============================================================
    onFloodPoints(async (data) => {
        const rawArray = Object.values(data || {});
        console.log('📦 Raw flood_points:', rawArray.length);

        const allData = rawArray
            .map(p => ({
                latitude:   parseFloat(p.latitude),
                longitude:  parseFloat(p.longitude),
                depth:      parseFloat(p.depth) || 0,
                depth_raw:  p.depth_raw !== undefined && p.depth_raw !== null && p.depth_raw !== '' ? parseFloat(p.depth_raw) : null,
                status:     (p.status || 'aman').toLowerCase(),
                location:   p.location || '-',
                timestamp:  p.timestamp || Date.now(),
                imuZ:       parseFloat(p.imuZ) || 0,
                imuMag:     parseFloat(p.imuMag) || 0,
                pitch:      parseFloat(p.pitch) || 0,
                roll:       parseFloat(p.roll) || 0,
                segment_id: p.segment_id || '',
                depth_valid: p.depth_valid !== false,
                source:     String(p.source || 'gps').toLowerCase().trim(),
                satellites: parseInt(p.satellites) || 0,
                hdop:       p.hdop !== undefined && p.hdop !== null && p.hdop !== '' ? parseFloat(p.hdop) : null,
                device:     p.device || ''
            }))
            .filter(p => !isNaN(p.latitude) && !isNaN(p.longitude))
            .sort((a, b) => a.timestamp - b.timestamp);

        currentAllData = allData;
        currentVehicleData = allData.filter(p => p.source === 'gps');

        // FILTER: HANYA depth >= 3 cm
        const withFlood = allData.filter(p =>
            p.source === 'gps' &&
            p.depth >= DRY_THRESHOLD &&
            p.segment_id &&
            p.depth_valid !== false
        );

        if (withFlood.length > 0 && typeof matchToRoad === 'function') {
            const matched = await matchToRoad(withFlood);
            currentFloodData   = matched.matched ? matched.matched.filter(p => p.matched) : withFlood;
            currentOffRoadData = matched.matched ? matched.matched.filter(p => !p.matched) : [];
        } else {
            currentFloodData = [];
            currentOffRoadData = [];
        }

        // GROUP SEGMENT — 1 segment = 1 titik flood
        currentFloodSegments = groupFloodSegments(currentFloodData);

        console.log(`📊 GPS: ${currentVehicleData.length} | Raw: ${currentFloodData.length} | Segmen: ${currentFloodSegments.length}`);

        // 📅 Perbarui daftar tanggal yang tersedia (dan reset ke "semua" jika tanggal terpilih sudah tidak ada data)
        populateDayOptions(currentAllData);

        updateUI(currentAllData, { 
            filterTable: true, 
            segmentCount: currentFloodSegments.length 
        });
        
        // 🔧 APPLY FILTER RIWAYAT (jika sedang di halaman history, akan otomatis terupdate)
        applyHistoryFilter(); 
        
        updateNotif(currentAllData);
        updateCharts(currentFloodData);
        updateFloodSegmentsTable(currentFloodSegments);

        // Peta digambar dari data yang sudah disaring tanggal (tanpa filter = sama seperti sebelumnya)
        redrawMapForSelectedDay(false);

        if (currentVehicleData.length > 0 && typeof prefetchStreetNames === 'function') {
            prefetchStreetNames(currentVehicleData).then(() => {
                currentAllData.forEach(p => {
                    const name = geocodeCache[gridKey(p.latitude, p.longitude)];
                    if (name) p.location = name;
                });
                updateUI(currentAllData, { 
                    filterTable: true, 
                    segmentCount: currentFloodSegments.length 
                });
                applyHistoryFilter();
            });
        }
    });

    // ============================================================
    // LISTENER: CURRENT READING
    // ============================================================
    onCurrentReading((reading) => {
        if (!reading || !reading.depth) return;

        const readingTs = reading.timestamp || 0;
        if (!window._lastReadingTs || readingTs !== window._lastReadingTs) {
            window._lastReadingTs = readingTs;
            window._lastReadingReceivedAt = Date.now();
        }

        const depth  = parseFloat(reading.depth) || 0;
        const imuZ   = parseFloat(reading.imuZ) || 0;
        const lat    = parseFloat(reading.latitude) || 0;
        const lng    = parseFloat(reading.longitude) || 0;
        const sats   = parseInt(reading.satellites) || 0;
        const status = (reading.status || 'aman').toLowerCase();
        const source = reading.source || 'fallback';

        // AUTO DELETE (DETEKSI SURUT)
        if (depth < DRY_THRESHOLD && lat !== 0 && lng !== 0 && source === 'gps' && sats >= 4) {
            if (currentFloodSegments && currentFloodSegments.length > 0) {
                currentFloodSegments.forEach(seg => {
                    const dist = haversine(lat, lng, seg.centerLat, seg.centerLng);
                    if (dist <= 40.0) {
                        if (!window._deletingSegments) window._deletingSegments = {};
                        if (!window._deletingSegments[seg.segment_id]) {
                            window._deletingSegments[seg.segment_id] = true;
                            const idsToDelete = seg.segment_id.split(', ');
                            deleteFloodPointsBySegment(idsToDelete).then(() => {
                                setTimeout(() => { delete window._deletingSegments[seg.segment_id]; }, 5000);
                            });
                        }
                    }
                });
            }
        }

        const depthEl = document.getElementById('currentDepth');
        if (depthEl) {
            depthEl.textContent = depth.toFixed(1) + ' cm';
            depthEl.style.color = status === 'bahaya' ? '#ef4444' :
                                  status === 'siaga'  ? '#f59e0b' : 
                                  status === 'kering' ? '#64748b' : '#22c55e';
        }

        const imuEl = document.getElementById('currentImu');
        if (imuEl) imuEl.textContent = imuZ.toFixed(2) + ' g';

        const coordEl = document.getElementById('currentCoord');
        if (coordEl) {
            coordEl.textContent = lat.toFixed(6) + '°, ' + lng.toFixed(6) + '°';
            coordEl.style.color = (source === 'gps' && sats >= 4) ? '#22c55e' : '#f59e0b';
        }

        clearTimeout(currentReadingTimer);
        currentReadingTimer = setTimeout(() => {
            if (firebaseConnected) clearSensorReadout();
        }, READING_TIMEOUT_MS);
    });

    // ============================================================
    // LISTENER: ROAD EVENTS
    // ============================================================
    onRoadEvents((data) => {
        currentEvents = data || {};
        window._roadEventsCache = currentEvents;

        if (typeof renderRoadEvents === 'function') renderRoadEvents(currentEvents);
        if (typeof updateEventChart === 'function') updateEventChart(currentEvents);
        updateEventsTable(currentEvents);
    });

    // ============================================================
    // LISTENER: SENSOR LOGS
    // ============================================================
    if (typeof onSensorLogs === 'function') {
        onSensorLogs((data) => {
            console.log('📊 Sensor logs loaded:', Object.keys(data).length);
            updateSensorLogsUI(data);
        });
    }

    // ============================================================
    // LISTENER: SYSTEM STATUS
    // ============================================================
    onSystemStatus((status) => {
        const lastUpdate = status.last_update || 0;
        const now = Date.now();

        const isFirstLoad = window._lastStatusUpdate === undefined;
        const isNewValue  = !isFirstLoad && lastUpdate !== window._lastStatusUpdate;

        if (isNewValue) {
            window._lastStatusReceivedAt = now;
            window._hasLiveUpdate = true;
        } else if (isFirstLoad) {
            window._hasLiveUpdate = false;
        }

        window._lastStatusUpdate = lastUpdate;

        const timeSinceLive = now - (window._lastStatusReceivedAt || 0);
        const isFresh = window._hasLiveUpdate && timeSinceLive < DEVICE_TIMEOUT_MS;

        const isEspOnline = isFresh && (
            status.esp32_online === true ||
            status.esp32_online === 'true' ||
            status.esp32_online === 1 ||
            status.esp32_online === '1'
        );

        const ind = document.getElementById('espIndicator');
        if (ind) {
            if (!firebaseConnected) {
                ind.innerHTML = '<i class="ti ti-circle-filled" style="color:#f59e0b;"></i> Firebase Terputus';
            } else if (!window._hasLiveUpdate) {
                ind.innerHTML = '<i class="ti ti-circle-filled" style="color:#94a3b8;"></i> ESP32 Menunggu...';
            } else if (isEspOnline) {
                ind.innerHTML = '<i class="ti ti-circle-filled" style="color:#22c55e;"></i> ESP32 Online';
            } else {
                ind.innerHTML = '<i class="ti ti-circle-filled" style="color:#ef4444;"></i> ESP32 Offline';
            }
        }

        if (isFresh && status.last_update) {
            setText('lastUpdate', 'Update: ' + formatTime(status.last_update));
        } else {
            setText('lastUpdate', 'Update: --:--:--');
        }

        if (!firebaseConnected || !window._hasLiveUpdate) {
            updateSensorStatus({
                sensor: 'menunggu', imu: 'menunggu',
                gps: 'menunggu', esp: 'menunggu'
            });
        } else if (isFresh) {
            updateSensorStatus({
                sensor: status.sensor_status || 'menunggu',
                imu:    status.imu_status    || 'menunggu',
                gps:    status.gps_status    || 'menunggu',
                esp:    isEspOnline ? 'online' : 'offline'
            });
        } else {
            updateSensorStatus({
                sensor: 'offline', imu: 'offline',
                gps: 'offline', esp: 'offline'
            });
        }

        clearTimeout(deviceStatusTimer);
        deviceStatusTimer = setTimeout(() => {
            if (firebaseConnected) forceOfflineStatus();
        }, DEVICE_TIMEOUT_MS);
    });

    setTimeout(() => {
        if (typeof initRoadEventLayer === 'function') initRoadEventLayer(map);
        if (typeof listenRoadEvents === 'function') listenRoadEvents();
    }, 500);

    setupExportButtons();

    const btnFocus = document.getElementById('btnFocusVehicle');
    if (btnFocus) {
        btnFocus.addEventListener('click', () => {
            if (!currentVehicleData || currentVehicleData.length === 0) {
                alert('Belum ada data kendaraan. Pastikan GPS sudah fix (sat ≥ 4).');
                return;
            }
            const last = currentVehicleData[currentVehicleData.length - 1];
            map.setView([last.latitude, last.longitude], 18);
            if (typeof vehicleMarker !== 'undefined' && vehicleMarker) {
                if (!map.hasLayer(vehicleMarker)) vehicleMarker.addTo(map);
                vehicleMarker.setLatLng([last.latitude, last.longitude]);
                vehicleMarker.openPopup();
            }
        });
    }
});

// ============================================================
// GROUP FLOOD POINTS → SEGMENTS (1 segment = 1 titik flood)
// ============================================================
function groupFloodSegments(floodData) {
    if (!floodData || floodData.length === 0) return [];

    // Satu segment_id menghasilkan tepat satu segmen/marker.
    // Semua pembacaan berulang dengan ID yang sama digabungkan.
    const groups = new Map();

    floodData.forEach(p => {
        const segmentId = String(p.segment_id || '').trim();
        if (!segmentId) return;

        if (!groups.has(segmentId)) groups.set(segmentId, []);
        groups.get(segmentId).push(p);
    });

    return Array.from(groups.entries()).map(([segmentId, points]) => {
        const sortedPoints = [...points].sort(
            (a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0)
        );

        const depths = sortedPoints
            .map(p => Number(p.depth))
            .filter(Number.isFinite);
        const avgDepth = depths.length
            ? depths.reduce((sum, value) => sum + value, 0) / depths.length
            : 0;
        const maxDepth = depths.length ? Math.max(...depths) : 0;

        const validCoordinates = sortedPoints.filter(p =>
            Number.isFinite(Number(p.latitude)) &&
            Number.isFinite(Number(p.longitude))
        );
        const centerLat = validCoordinates.length
            ? validCoordinates.reduce((sum, p) => sum + Number(p.latitude), 0) / validCoordinates.length
            : 0;
        const centerLng = validCoordinates.length
            ? validCoordinates.reduce((sum, p) => sum + Number(p.longitude), 0) / validCoordinates.length
            : 0;

        const timestamps = sortedPoints
            .map(p => Number(p.timestamp))
            .filter(Number.isFinite);
        const firstTimestamp = timestamps.length ? Math.min(...timestamps) : 0;
        const lastTimestamp = timestamps.length ? Math.max(...timestamps) : 0;

        let lengthM = 0;
        for (let i = 1; i < validCoordinates.length; i++) {
            lengthM += haversine(
                Number(validCoordinates[i - 1].latitude),
                Number(validCoordinates[i - 1].longitude),
                Number(validCoordinates[i].latitude),
                Number(validCoordinates[i].longitude)
            );
        }

        const category = avgDepth < APP.thresholdSiaga
            ? 'aman'
            : avgDepth < APP.thresholdBahaya ? 'siaga' : 'bahaya';

        return {
            segment_id: segmentId,
            pointCount: points.length,
            avgDepth: Math.round(avgDepth * 10) / 10,
            maxDepth: Math.round(maxDepth * 10) / 10,
            category,
            centerLat,
            centerLng,
            firstTimestamp,
            lastTimestamp,
            durationSec: Math.round((lastTimestamp - firstTimestamp) / 1000),
            lengthM: Math.round(lengthM * 10) / 10,
            source: sortedPoints[0]?.source || 'gps',
            points: sortedPoints
        };
    }).sort((a, b) => b.lastTimestamp - a.lastTimestamp);
}

function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat/2)**2 +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
              Math.sin(dLng/2)**2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

// ============================================================
// FUNGSI FILTER PENCARIAN RIWAYAT GENANGAN
// ============================================================
function applyHistoryFilter() {
    const rawSearch = (document.getElementById('historySearch')?.value || '').toLowerCase().trim();
    const filterStatus = document.getElementById('historyFilterStatus')?.value || 'all';

    // 🔧 Pisahkan kata kunci berdasarkan koma (jika ada lebih dari 1 segmen)
    const searchTerms = rawSearch.split(',').map(t => t.trim()).filter(t => t !== '');

    const filtered = currentAllData.filter(d => {
        if (filterStatus !== 'all' && (d.status || '').toLowerCase() !== filterStatus) return false;
        if (selectedDay !== 'all' && dayKey(d.timestamp) !== selectedDay) return false;

        if (searchTerms.length > 0) {
            const text = `${d.segment_id} ${d.location} ${d.latitude} ${d.longitude}`.toLowerCase();
            // 🔧 Cek apakah SALAH SATU dari ID segmen cocok dengan data
            const matchesAnyTerm = searchTerms.some(term => text.includes(term));
            if (!matchesAnyTerm) return false;
        }
        return true;
    });

    updateHistoryTable(filtered);
}
// ============================================================
// HANDLER SEARCH BAR RIWAYAT
// ============================================================
function setupHistoryHandlers() {
    const searchInput = document.getElementById('historySearch');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            clearTimeout(window._historySearchTimer);
            window._historySearchTimer = setTimeout(applyHistoryFilter, 300);
        });
    }

    const filterStatus = document.getElementById('historyFilterStatus');
    if (filterStatus) filterStatus.addEventListener('change', applyHistoryFilter);

    const btnReset = document.getElementById('btnResetHistoryFilter');
    if (btnReset) {
        btnReset.addEventListener('click', () => {
            if (searchInput) searchInput.value = '';
            if (filterStatus) filterStatus.value = 'all';
            setSelectedDay('all'); // juga memanggil applyHistoryFilter()
        });
    }

    const btnExportCSV = document.getElementById('btnExportHistoryCSV');
    if (btnExportCSV) {
        btnExportCSV.addEventListener('click', exportHistoryAllCSV);
    }
}

// ============================================================
// FILTER TANGGAL (PETA + RIWAYAT GENANGAN)
// Satu pilihan tanggal dipakai bersama oleh dropdown di peta (#mapDayFilter)
// dan di Riwayat Genangan (#historyDayFilter). Hari dihitung dalam WITA
// (Asia/Makassar, UTC+8) agar sama dengan jam yang tampil di dashboard.
// Hanya memengaruhi tampilan peta & tabel riwayat; statistik, grafik, notifikasi,
// auto-hapus segmen, dan ekspor CSV tetap memakai seluruh data.
// ============================================================
const DAY_TZ_OFFSET_MS = 8 * 3600 * 1000;

function dayKey(ts) {
    const t = Number(ts);
    if (!Number.isFinite(t) || t <= 0) return null;
    return new Date(t + DAY_TZ_OFFSET_MS).toISOString().slice(0, 10);   // 'YYYY-MM-DD'
}

function dayOptionText(day, count) {
    const [y, m, d] = day.split('-');
    return `${d}/${m}/${y} · ${count} data`;
}

function populateDayOptions(data) {
    const counts = new Map();
    (data || []).forEach(p => {
        const k = dayKey(p.timestamp);
        if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
    const days = [...counts.keys()].sort().reverse();   // terbaru di atas

    // Tanggal terpilih sudah tidak punya data (mis. segmen dihapus otomatis) -> kembali ke semua
    if (selectedDay !== 'all' && !counts.has(selectedDay)) selectedDay = 'all';

    const signature = days.join(',');
    [['mapDayFilter', 'Semua tanggal'], ['historyDayFilter', 'Semua Tanggal']].forEach(([id, allLabel]) => {
        const sel = document.getElementById(id);
        if (!sel) return;

        if (sel.dataset.days !== signature) {
            // Daftar tanggal berubah -> bangun ulang opsi
            sel.innerHTML = `<option value="all">${allLabel}</option>` +
                days.map(d => `<option value="${d}">${dayOptionText(d, counts.get(d))}</option>`).join('');
            sel.dataset.days = signature;
        } else {
            // Daftar tanggal sama -> hanya segarkan jumlah data, tanpa membangun ulang
            // (supaya dropdown yang sedang dibuka tidak menutup saat data live masuk)
            Array.from(sel.options).forEach(o => {
                if (o.value === 'all') return;
                const text = dayOptionText(o.value, counts.get(o.value));
                if (o.textContent !== text) o.textContent = text;
            });
        }
        sel.value = selectedDay;
    });
}

function syncDaySelects() {
    ['mapDayFilter', 'historyDayFilter'].forEach(id => {
        const sel = document.getElementById(id);
        if (sel && sel.value !== selectedDay) sel.value = selectedDay;
    });
}

// Data untuk peta, disaring menurut tanggal terpilih. Variabel global (currentFloodSegments, dll.)
// tetap utuh karena dipakai fitur lain (mis. auto-hapus segmen).
function getDayFilteredMapData() {
    if (selectedDay === 'all') {
        return { vehicle: currentVehicleData, segments: currentFloodSegments, offRoad: currentOffRoadData };
    }
    const inDay = ts => dayKey(ts) === selectedDay;
    return {
        vehicle:  currentVehicleData.filter(p => inDay(p.timestamp)),
        segments: currentFloodSegments.filter(s => inDay(s.firstTimestamp) || inDay(s.lastTimestamp)),
        offRoad:  currentOffRoadData.filter(p => inDay(p.timestamp))
    };
}

function fitMapToDayData(m) {
    if (selectedDay === 'all') return;
    if (typeof map === 'undefined' || !map || typeof L === 'undefined') return;
    // Peta sedang tersembunyi (halaman lain) -> lewati; tombol "Fit" tetap bisa dipakai nanti
    const c = map.getContainer && map.getContainer();
    if (c && c.offsetWidth === 0) return;

    const pts = m.segments
        .map(s => [Number(s.centerLat), Number(s.centerLng)])
        .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && (a !== 0 || b !== 0));
    if (pts.length === 0) return;
    map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 17 });
}

function redrawMapForSelectedDay(fit) {
    const m = getDayFilteredMapData();
    return redrawMapFromData(m.vehicle, m.segments, m.offRoad)
        .then(() => { if (fit) fitMapToDayData(m); })
        .catch(err => console.error('Map error:', err));
}

function setSelectedDay(day, opts) {
    const changed = day !== selectedDay;
    selectedDay = day;
    syncDaySelects();
    applyHistoryFilter();
    if (changed) redrawMapForSelectedDay(!(opts && opts.fit === false));
}

function setupDayFilterHandlers() {
    ['mapDayFilter', 'historyDayFilter'].forEach(id => {
        const sel = document.getElementById(id);
        if (sel) sel.addEventListener('change', () => setSelectedDay(sel.value));
    });
}

// ============================================================
// EKSPOR RIWAYAT GENANGAN — SEMUA PEMBACAAN (TANPA PENGELOMPOKAN)
// Satu baris CSV untuk setiap entri flood_points di Firebase.
// Ekspor tidak mengikuti filter tabel agar seluruh riwayat terunduh.
// ============================================================
function exportHistoryAllCSV() {
    const data = [...(currentAllData || [])]
        .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));

    if (!data.length) {
        alert('Tidak ada data riwayat genangan untuk diekspor.');
        return;
    }

    const headers = [
        'No', 'Timestamp', 'Waktu', 'Depth_cm', 'Status', 'Raw_cm',
        'Latitude', 'Longitude', 'Satellites', 'HDOP', 'Source',
        'IMU_Z', 'IMU_Mag', 'Pitch', 'Segment_ID', 'Device'
    ];

    const csvEscape = value => {
        let text = value === null || value === undefined ? '' : String(value);
        // Cegah formula injection saat CSV dibuka di aplikasi spreadsheet.
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replace(/"/g, '""')}"`;
    };

    const numberOrBlank = (value, digits) => {
        if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '';
        return digits === undefined ? Number(value) : Number(value).toFixed(digits);
    };

    const csvRows = data.map((row, index) => [
        index + 1,
        row.timestamp || '',
        row.timestamp ? formatDateTime(row.timestamp) : '',
        numberOrBlank(row.depth, 1),
        row.status || '',
        numberOrBlank(row.depth_raw, 1),
        numberOrBlank(row.latitude, 6),
        numberOrBlank(row.longitude, 6),
        numberOrBlank(row.satellites),
        numberOrBlank(row.hdop, 1),
        row.source || '',
        numberOrBlank(row.imuZ, 3),
        numberOrBlank(row.imuMag, 3),
        numberOrBlank(row.pitch, 2),
        row.segment_id || '',
        row.device || ''
    ]);

    const csv = '\uFEFF' + [headers, ...csvRows]
        .map(line => line.map(csvEscape).join(','))
        .join('\r\n');

    downloadFile(csv, `riwayat_genangan_semua_data_${formatDateForFile()}.csv`, 'text/csv;charset=utf-8;');
}

// ============================================================
// (SISA KODE APP.JS DI BAWAH INI TETAP SAMA PERSIS SEPERTI ASLINYA)
// ============================================================
function clearSensorReadout() {
    const depthEl = document.getElementById('currentDepth');
    if (depthEl) {
        depthEl.textContent = '-- cm';
        depthEl.style.color = '#94a3b8';
    }
    const imuEl = document.getElementById('currentImu');
    if (imuEl) imuEl.textContent = '-- g';
    const coordEl = document.getElementById('currentCoord');
    if (coordEl) {
        coordEl.textContent = '--°, --°';
        coordEl.style.color = '#94a3b8';
    }
}

function forceOfflineStatus() {
    const ind = document.getElementById('espIndicator');
    if (ind) {
        ind.innerHTML = '<i class="ti ti-circle-filled" style="color:#ef4444;"></i> ESP32 Offline';
    }
    setText('lastUpdate', 'Update: --:--:--');

    updateSensorStatus({
        sensor: 'offline', imu: 'offline',
        gps: 'offline', esp: 'offline'
    });

    clearSensorReadout();
}

function setupLegendToggle() {
    const legend = document.getElementById('mapLegend');
    const toggle = document.getElementById('legendToggle');

    if (!legend || !toggle) return;

    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        legend.classList.toggle('collapsed');
        localStorage.setItem('legendCollapsed', legend.classList.contains('collapsed'));
    });

    const savedState = localStorage.getItem('legendCollapsed');
    if (savedState === 'true') legend.classList.add('collapsed');
    if (window.innerWidth <= 768 && savedState === null) legend.classList.add('collapsed');
}

function setupSensorLogsHandlers() {
    const searchInput = document.getElementById('logsSearch');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            clearTimeout(window._logsSearchTimer);
            window._logsSearchTimer = setTimeout(applyLogsFilter, 300);
        });
    }

    const filterStatus = document.getElementById('logsFilterStatus');
    if (filterStatus) filterStatus.addEventListener('change', applyLogsFilter);

    const filterSource = document.getElementById('logsFilterSource');
    if (filterSource) filterSource.addEventListener('change', applyLogsFilter);

    const btnRefresh = document.getElementById('btnRefreshLogs');
    if (btnRefresh) {
        btnRefresh.addEventListener('click', () => {
            btnRefresh.innerHTML = '<i class="ti ti-loader ti-spin"></i>';
            if (typeof onSensorLogsOnce === 'function') {
                onSensorLogsOnce((data) => {
                    updateSensorLogsUI(data);
                    btnRefresh.innerHTML = '<i class="ti ti-refresh"></i>';
                });
            } else {
                btnRefresh.innerHTML = '<i class="ti ti-refresh"></i>';
            }
        });
    }

    const btnCSV = document.getElementById('btnExportLogsCSV');
    if (btnCSV) btnCSV.addEventListener('click', () => exportLogsCSV());

    const btnJSON = document.getElementById('btnExportLogsJSON');
    if (btnJSON) btnJSON.addEventListener('click', () => exportLogsJSON());

    const btnExcel = document.getElementById('btnExportLogsExcel');
    if (btnExcel) btnExcel.addEventListener('click', () => exportLogsExcel());
}

function updateSensorLogsUI(logsData) {
    currentLogsData = logsData;
    applyLogsFilter();
    updateLogsStats();
}

// Terapkan filter (cari / status / source) yang sedang aktif di UI, lalu urutkan
// dari terbaru. Dipakai oleh tabel (1000 log terbaru) dan oleh ekspor (semua log).
function filterAndSortLogs(logsObj) {
    const search = (document.getElementById('logsSearch')?.value || '').toLowerCase().trim();
    const filterStatus = document.getElementById('logsFilterStatus')?.value || 'all';
    const filterSource = document.getElementById('logsFilterSource')?.value || 'all';

    return Object.entries(logsObj || {})
        .map(([key, log]) => ({
            ...log,
            _key: key, 
            _depth: parseFloat(log.depth) || 0,
            _timestamp: parseFloat(log.timestamp) || 0
        }))
        .filter(log => {
            if (filterStatus !== 'all' && (log.status || '').toLowerCase() !== filterStatus) return false;
            if (filterSource !== 'all' && (log.source || '').toLowerCase() !== filterSource) return false;
            if (search) {
                const text = `${log.status} ${log.source} ${log.segment_id} ${log.latitude} ${log.longitude}`.toLowerCase();
                if (!text.includes(search)) return false;
            }
            return true;
        })
        .sort((a, b) => b._timestamp - a._timestamp);
}

function applyLogsFilter() {
    filteredLogsData = filterAndSortLogs(currentLogsData);
    renderLogsTable();
}

function renderLogsTable() {
    const tbody = document.getElementById('logsTableBody');
    if (!tbody) return;

    const countEl = document.getElementById('logsCount');

    if (filteredLogsData.length === 0) {
        tbody.innerHTML = '<tr><td colspan="15" class="empty">Tidak ada data</td></tr>';
        if (countEl) countEl.textContent = '(0 entri)';
        return;
    }

    const latest = filteredLogsData.slice(0, 100);

    tbody.innerHTML = latest.map((log, i) => {
        const st = getStatusLabel(log.status);
        const lat = parseFloat(log.latitude) || 0;
        const lng = parseFloat(log.longitude) || 0;
        const depth = parseFloat(log.depth) || 0;
        const raw = parseFloat(log.depth_raw) || 0;
        const hdop = parseFloat(log.hdop) || 0;
        const imuZ = parseFloat(log.imuZ) || 0;
        const imuMag = parseFloat(log.imuMag) || 0;
        const pitch = parseFloat(log.pitch) || 0;
        const roll = parseFloat(log.roll) || 0;
        const segment = (log.segment_id || '-').substring(0, 12);

        return `<tr>
            <td>${i + 1}</td>
            <td style="white-space:nowrap;">${formatDateTime(log.timestamp)}</td>
            <td><strong>${depth.toFixed(1)}</strong></td>
            <td><span class="status-badge ${st.cls}">${st.label}</span></td>
            <td>${raw.toFixed(1)}</td>
            <td style="font-size:10px; font-family:monospace;">${lat.toFixed(5)},<br>${lng.toFixed(5)}</td>
            <td>${log.satellites || 0}</td>
            <td>${hdop.toFixed(1)}</td>
            <td>${imuZ.toFixed(2)}</td>
            <td>${imuMag.toFixed(2)}</td>
            <td>${pitch.toFixed(1)}°</td>
            <td>${roll.toFixed(1)}°</td>
            <td style="font-size:10px;">${segment}</td>
            <td><span class="sub-badge">${log.source || '-'}</span></td>
            <td style="text-align:center;">
                <button class="btn-icon" onclick="hapusLogSensor('${log._key}')" title="Hapus data ini">
                    <i class="ti ti-trash"></i>
                </button>
            </td>
        </tr>`;
    }).join('');

    if (countEl) {
        countEl.textContent = `(${latest.length} / ${filteredLogsData.length} entri)`;
    }
}

function updateLogsStats() {
    const allLogs = Object.values(currentLogsData || {});
    const total = allLogs.length;

    const totalEl = document.getElementById('logsTotal');
    if (totalEl) totalEl.textContent = total;

    if (total === 0) return;

    const latest = allLogs.reduce((max, l) => {
        const t = parseFloat(l.timestamp) || 0;
        return t > max ? t : max;
    }, 0);
    const latestEl = document.getElementById('logsLatest');
    if (latestEl) latestEl.textContent = formatTime(latest);

    const depths = allLogs.map(l => parseFloat(l.depth) || 0).filter(d => d > 0);
    if (depths.length > 0) {
        const avg = depths.reduce((a, b) => a + b, 0) / depths.length;
        const max = Math.max(...depths);

        const avgEl = document.getElementById('logsAvgDepth');
        if (avgEl) avgEl.textContent = avg.toFixed(1);

        const maxEl = document.getElementById('logsMaxDepth');
        if (maxEl) maxEl.textContent = max.toFixed(1);
    }
}

// ============================================================
// EKSPOR SENSOR LOGS — MENGAMBIL SEMUA LOG DARI FIREBASE
// Tabel hanya memuat 1000 log terbaru (lihat firebase-config.js), tetapi ekspor
// mengambil seluruh node sensor_logs tanpa limit, lalu menerapkan filter yang
// sedang aktif (cari / status / source) seperti sebelumnya.
// Mengembalikan null jika gagal, supaya tidak diam-diam mengekspor data parsial.
// ============================================================
async function getLogsForExport(btnId) {
    const btn = document.getElementById(btnId);
    const originalHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Mengambil data...';
    }
    try {
        const allLogs = await fetchAllSensorLogs();
        return filterAndSortLogs(allLogs);
    } catch (err) {
        console.error('Gagal mengambil seluruh sensor_logs:', err);
        alert('Gagal mengambil seluruh data log dari Firebase. Ekspor dibatalkan.\n' + (err && err.message ? err.message : err));
        return null;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    }
}

async function exportLogsCSV() {
    const data = await getLogsForExport('btnExportLogsCSV');
    if (!data) return;
    if (data.length === 0) { alert('Tidak ada data untuk diexport'); return; }

    const headers = [
        'No', 'Timestamp', 'Waktu', 'Depth_cm', 'Status', 'Raw_cm',
        'Latitude', 'Longitude', 'Satellites', 'HDOP', 'Source',
        'IMU_Z', 'IMU_Mag', 'Pitch', 'Roll', 'Segment_ID', 'Device'
    ];

    let csv = headers.join(',') + '\n';

    data.forEach((log, i) => {
        const row = [
            i + 1, log.timestamp || '', formatTime(log.timestamp),
            parseFloat(log.depth) || 0, log.status || '',
            parseFloat(log.depth_raw) || 0, log.latitude || '',
            log.longitude || '', log.satellites || 0, log.hdop || '',
            log.source || '', log.imuZ || '', log.imuMag || '',
            log.pitch || '', log.roll || '', log.segment_id || '',
            log.device || ''
        ];
        csv += row.map(v => `"${v}"`).join(',') + '\n';
    });

    downloadFile(csv, `sensor_logs_${formatDateForFile()}.csv`, 'text/csv;charset=utf-8;');
}

async function exportLogsJSON() {
    const data = await getLogsForExport('btnExportLogsJSON');
    if (!data) return;
    if (data.length === 0) { alert('Tidak ada data untuk diexport'); return; }
    downloadFile(JSON.stringify(data, null, 2), `sensor_logs_${formatDateForFile()}.json`, 'application/json');
}

async function exportLogsExcel() {
    const data = await getLogsForExport('btnExportLogsExcel');
    if (!data) return;
    if (data.length === 0) { alert('Tidak ada data untuk diexport'); return; }

    let html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head><body><table border="1">';
    html += '<tr style="background:#0f172a; color:#fff; font-weight:bold;">';
    ['No', 'Waktu', 'Depth (cm)', 'Status', 'Raw (cm)', 'Latitude', 'Longitude',
     'Satellites', 'HDOP', 'Source', 'IMU Z', 'IMU Mag', 'Pitch', 'Roll', 'Segment', 'Device']
        .forEach(h => html += `<th>${h}</th>`);
    html += '</tr>';

    data.forEach((log, i) => {
        html += '<tr>';
        html += `<td>${i + 1}</td>`;
        html += `<td>${formatDateTime(log.timestamp)}</td>`;
        html += `<td>${parseFloat(log.depth) || 0}</td>`;
        html += `<td>${log.status || ''}</td>`;
        html += `<td>${parseFloat(log.depth_raw) || 0}</td>`;
        html += `<td>${log.latitude || ''}</td>`;
        html += `<td>${log.longitude || ''}</td>`;
        html += `<td>${log.satellites || 0}</td>`;
        html += `<td>${log.hdop || ''}</td>`;
        html += `<td>${log.source || ''}</td>`;
        html += `<td>${log.imuZ || ''}</td>`;
        html += `<td>${log.imuMag || ''}</td>`;
        html += `<td>${log.pitch || ''}</td>`;
        html += `<td>${log.roll || ''}</td>`;
        html += `<td>${log.segment_id || ''}</td>`;
        html += `<td>${log.device || ''}</td>`;
        html += '</tr>';
    });

    html += '</table></body></html>';
    downloadFile(html, `sensor_logs_${formatDateForFile()}.xls`, 'application/vnd.ms-excel');
}

function formatDateForFile() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function setupNavigation() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    const menuToggle = document.getElementById('menuToggle');
    const sidebarClose = document.getElementById('sidebarClose');

    function openSidebar() {
        if (sidebar) sidebar.classList.add('open');
        if (overlay) overlay.classList.add('active');
        document.body.classList.add('sidebar-open');
    }

    function closeSidebar() {
        if (sidebar) sidebar.classList.remove('open');
        if (overlay) overlay.classList.remove('active');
        document.body.classList.remove('sidebar-open');
        setTimeout(() => {
            if (typeof map !== 'undefined' && map) map.invalidateSize();
        }, 350);
    }

    if (menuToggle) {
        menuToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            if (sidebar && sidebar.classList.contains('open')) closeSidebar();
            else openSidebar();
        });
    }
    if (sidebarClose) sidebarClose.addEventListener('click', closeSidebar);
    if (overlay) overlay.addEventListener('click', closeSidebar);

    document.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', function (e) {
            e.preventDefault();
            const page = this.dataset.page;

            document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
            this.classList.add('active');
            document.querySelectorAll('.page-content').forEach(p => p.classList.remove('active'));

            const target = document.getElementById('page-' + page);
            if (target) target.classList.add('active');

            const titleEl = document.getElementById('pageTitle');
            if (titleEl) titleEl.textContent = this.querySelector('span').textContent;

            closeSidebar();

            if (page === 'map' && map) setTimeout(() => map.invalidateSize(), 200);
            if (page === 'stats') {
                updateCharts(currentFloodData);
                if (typeof updateEventChart === 'function') updateEventChart(currentEvents);
            }
            if (page === 'sensorlogs') {
                applyLogsFilter();
                updateLogsStats();
            }
            if (page === 'history') {
                applyHistoryFilter();
            }
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sidebar && sidebar.classList.contains('open')) closeSidebar();
    });
}

function setupSettings() {
    const btn = document.getElementById('btnSaveSettings');
    if (!btn) return;

    btn.addEventListener('click', () => {
        const s = parseInt(document.getElementById('thresholdSiaga').value);
        const b = parseInt(document.getElementById('thresholdBahaya').value);
        const imu = parseFloat(document.getElementById('thresholdImu').value);

        if (s >= b) { alert('⚠️ Nilai Siaga harus lebih kecil dari Bahaya!'); return; }

        APP.thresholdSiaga = s;
        APP.thresholdBahaya = b;
        APP.thresholdImu = imu;
        alert('✅ Pengaturan disimpan!');
    });
}

let adminUnlocked = false;
let adminClickCount = 0;
let adminClickTimer = null;

function setupAdminPanel() {
    const header = document.getElementById('settingsHeader');
    const panel = document.getElementById('adminPanel');
    if (!header || !panel) return;

    header.addEventListener('click', () => {
        adminClickCount++;
        clearTimeout(adminClickTimer);
        adminClickTimer = setTimeout(() => { adminClickCount = 0; }, 800);
        if (adminClickCount >= 5) { adminClickCount = 0; unlockAdmin(); }
    });

    let typedBuffer = '';
    document.addEventListener('keydown', (e) => {
        const currentPage = document.querySelector('.page-content.active');
        if (!currentPage || currentPage.id !== 'page-settings') return;
        if (e.key.length === 1 && /[a-zA-Z]/.test(e.key)) {
            typedBuffer += e.key.toLowerCase();
            if (typedBuffer.length > 10) typedBuffer = typedBuffer.slice(-10);
            if (typedBuffer.endsWith('admin')) { typedBuffer = ''; unlockAdmin(); }
        }
    });

    function unlockAdmin() {
        if (adminUnlocked) return;
        adminUnlocked = true;
        panel.style.display = 'block';
        if (!document.querySelector('.admin-active-indicator')) {
            const dot = document.createElement('div');
            dot.className = 'admin-active-indicator';
            document.body.appendChild(dot);
        }
    }

    function lockAdmin() {
        adminUnlocked = false;
        panel.style.display = 'none';
        const dot = document.querySelector('.admin-active-indicator');
        if (dot) dot.remove();
    }

    const btnResetView = document.getElementById('btnAdminResetView');
    if (btnResetView) btnResetView.addEventListener('click', () => resetViewOnly());

    const btnClearFlood = document.getElementById('btnAdminClearFlood');
    if (btnClearFlood) {
        btnClearFlood.addEventListener('click', () => {
            if (!confirm('⚠️ Hapus SEMUA flood_points?')) return;
            if (!confirm('Yakin?')) return;
            clearFloodPoints().then(() => { alert('✅ Dihapus'); resetViewOnly(); });
        });
    }

    const btnClearEvents = document.getElementById('btnAdminClearEvents');
    if (btnClearEvents) {
        btnClearEvents.addEventListener('click', () => {
            if (!confirm('⚠️ Hapus SEMUA road_events?')) return;
            if (!confirm('Yakin?')) return;
            clearRoadEvents().then(() => {
                alert('✅ Dihapus');
                if (typeof roadEventLayerGroup !== 'undefined' && roadEventLayerGroup) {
                    roadEventLayerGroup.clearLayers();
                }
            });
        });
    }

    const btnFullReset = document.getElementById('btnAdminFullReset');
    if (btnFullReset) {
        btnFullReset.addEventListener('click', () => {
            if (!confirm('⚠️⚠️ FULL RESET?')) return;
            if (!confirm('Yakin?')) return;
            if (!confirm('Lanjutkan?')) return;
            Promise.all([clearFloodPoints(), clearRoadEvents()]).then(() => {
                alert('✅ Full reset');
                resetViewOnly();
                if (typeof roadEventLayerGroup !== 'undefined' && roadEventLayerGroup) {
                    roadEventLayerGroup.clearLayers();
                }
            });
        });
    }

    const btnLock = document.getElementById('btnAdminLock');
    if (btnLock) btnLock.addEventListener('click', () => lockAdmin());
}

function resetViewOnly() {
    if (typeof map !== 'undefined' && map) map.setView(MAP_CONFIG.center, MAP_CONFIG.zoom);
    if (typeof floodLayerGroup !== 'undefined' && floodLayerGroup) floodLayerGroup.clearLayers();
    if (typeof roadEventLayerGroup !== 'undefined' && roadEventLayerGroup) roadEventLayerGroup.clearLayers();
    if (typeof vehicleMarker !== 'undefined' && vehicleMarker && map) {
        vehicleMarker.setLatLng(MAP_CONFIG.center);
    }
    if (typeof segmentPolylines !== 'undefined') segmentPolylines = {};
    if (typeof roadEventMarkers !== 'undefined') roadEventMarkers = [];
    if (typeof updateMapStats === 'function') updateMapStats(0, 0, 0);
    if (typeof isFirstLoad !== 'undefined') isFirstLoad = true;

    const notif = document.getElementById('notifBox');
    if (notif) notif.innerHTML = '<div class="notif-item info">Tampilan direset</div>';
}

function updateEventsTable(events) {
    const tb = document.getElementById('eventsTableBody');
    if (!tb) return;

    const arr = Object.entries(events || {});
    if (arr.length === 0) {
        tb.innerHTML = '<tr><td colspan="7" class="empty">Belum ada event</td></tr>';
        setText('eventCount', '(0 entri)');
        return;
    }

    const sorted = arr.sort((a, b) => b[1].timestamp - a[1].timestamp);
    tb.innerHTML = sorted.map(([key, e], i) => {
        const isPothole = e.event_type === 'pothole';
        const emoji = isPothole ? '🕳️' : '🚧';
        const label = isPothole ? 'Lubang' : 'Polisi Tidur';
        const cls = isPothole ? 'bahaya' : 'siaga';
        return `<tr>
            <td>${i+1}</td>
            <td>${formatDateTime(e.timestamp)}</td>
            <td><span class="status-badge ${cls}">${emoji} ${label}</span></td>
            <td>${(parseFloat(e.magnitude_g) || 0).toFixed(2)} g</td>
            <td>${(parseFloat(e.z_axis_g) || 0).toFixed(2)} g</td>
            <td style="font-size:11px;">
                ${(parseFloat(e.latitude)||0).toFixed(5)}, ${(parseFloat(e.longitude)||0).toFixed(5)}
            </td>
            <td style="text-align:center;">
                <button class="btn-icon" onclick="hapusEventJalan('${key}')" title="Hapus event ini">
                    <i class="ti ti-trash"></i>
                </button>
            </td>
        </tr>`;
    }).join('');

    setText('eventCount', `(${arr.length} entri)`);
}

function setupExportButtons() {
    const csv = document.getElementById('btnExportEventsCSV');
    if (csv) {
        csv.addEventListener('click', () => {
            const arr = Object.values(currentEvents);
            if (arr.length === 0) { alert('Tidak ada event'); return; }
            const headers = ['timestamp', 'event_type', 'latitude', 'longitude', 'magnitude_g', 'z_axis_g', 'delay_ms'];
            let out = headers.join(',') + '\n';
            arr.forEach(e => {
                out += headers.map(h => `"${e[h] !== undefined ? e[h] : ''}"`).join(',') + '\n';
            });
            downloadFile(out, `road_events_${Date.now()}.csv`, 'text/csv');
        });
    }

    const json = document.getElementById('btnExportEventsJSON');
    if (json) {
        json.addEventListener('click', () => {
            downloadFile(JSON.stringify(currentEvents, null, 2),
                `road_events_${Date.now()}.json`, 'application/json');
        });
    }

    const clr = document.getElementById('btnClearEvents');
    if (clr) {
        clr.addEventListener('click', () => {
            if (!confirm('Hapus semua event?')) return;
            clearRoadEvents().then(() => alert('✅ Dihapus'));
        });
    }
}

function downloadFile(content, filename, type) {
    const blob = new Blob([content], { type: type + ';charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
}

window.hapusLogSensor = function(key) {
    if (confirm('⚠️ Hapus data sensor log ini secara permanen?')) {
        deleteSensorLog(key)
            .then(() => alert('✅ Log sensor berhasil dihapus!'))
            .catch(err => alert('❌ Gagal menghapus: ' + err.message));
    }
};

window.hapusEventJalan = function(key) {
    if (confirm('⚠️ Hapus event jalan ini secara permanen?')) {
        deleteRoadEvent(key)
            .then(() => alert('✅ Event jalan berhasil dihapus!'))
            .catch(err => alert('❌ Gagal menghapus: ' + err.message));
    }
};

/// 🔧 FUNGSI TOMBOL LIHAT DETAIL DARI PETA
window.openDetailLogs = function(segmentId) {
    if (!segmentId) return;
    
    // Pindah ke halaman Riwayat
    const navLink = document.querySelector('.nav-link[data-page="history"]');
    if (navLink) navLink.click(); 
    
    // Isi kotak pencarian dengan seluruh ID segmen (misal: "seg_A, seg_B")
    const searchInput = document.getElementById('historySearch');
    if (searchInput) {
        searchInput.value = segmentId; 
        applyHistoryFilter();
    }
};

window.APP = APP;
window.initMap = initMap;
window.resetViewOnly = resetViewOnly;
window.updateSensorLogsUI = updateSensorLogsUI;
window.applyLogsFilter = applyLogsFilter;
window.DRY_THRESHOLD = DRY_THRESHOLD;

console.log('✅ app.js loaded');