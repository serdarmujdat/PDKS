import React, { useEffect, useRef, useState } from 'react';
import type { Map as LeafletMap, Circle, CircleMarker } from 'leaflet';
import { Search } from 'lucide-react';
import 'leaflet/dist/leaflet.css';

interface Props {
  latitude?: number;
  longitude?: number;
  radiusMeters: number;
  onChange: (lat: number, lon: number) => void;
}

const TURKEY_CENTER: [number, number] = [39.0, 35.0];

function hasCoords(lat?: number, lon?: number): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    !(Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001)
  );
}

/**
 * Haritadan işyeri merkezi seçimi (OpenStreetMap + Leaflet).
 * Haritaya tıklayın veya işareti sürükleyin; yeşil daire izin verilen alanı gösterir.
 */
export const GeofenceMapPicker: React.FC<Props> = ({ latitude, longitude, radiusMeters, onChange }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<CircleMarker | null>(null);
  const circleRef = useRef<Circle | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  // Create map once (leaflet is loaded lazily so it doesn't bloat the main bundle)
  useEffect(() => {
    let disposed = false;
    void import('leaflet')
      .then((mod) => {
        const L = (mod as any).default || mod;
        if (disposed || !containerRef.current || mapRef.current) return;
        const start: [number, number] = hasCoords(latitude, longitude)
          ? [latitude as number, longitude as number]
          : TURKEY_CENTER;
        const map = L.map(containerRef.current, { zoomControl: true }).setView(start, hasCoords(latitude, longitude) ? 16 : 6);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap',
        }).addTo(map);
        map.on('click', (e: any) => {
          onChangeRef.current(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
        });
        mapRef.current = map;
        // Modal layout may settle after mount
        setTimeout(() => map.invalidateSize(), 200);
        syncLayers(L);
      })
      .catch(() => setMapError('Harita yüklenemedi. Koordinatları elle girebilirsiniz.'));
    return () => {
      disposed = true;
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncLayers = (L: any) => {
    const map = mapRef.current;
    if (!map) return;
    if (!hasCoords(latitude, longitude)) {
      markerRef.current?.remove();
      circleRef.current?.remove();
      markerRef.current = null;
      circleRef.current = null;
      return;
    }
    const pos: [number, number] = [latitude as number, longitude as number];
    const radius = Math.max(10, Math.min(5000, Number(radiusMeters) || 250));
    if (!circleRef.current) {
      circleRef.current = L.circle(pos, { radius, color: '#059669', fillColor: '#10b981', fillOpacity: 0.15, weight: 2 }).addTo(map);
    } else {
      circleRef.current!.setLatLng(pos);
      circleRef.current!.setRadius(radius);
    }
    if (!markerRef.current) {
      markerRef.current = L.circleMarker(pos, { radius: 8, color: '#065f46', fillColor: '#059669', fillOpacity: 1, weight: 2 }).addTo(map);
    } else {
      markerRef.current!.setLatLng(pos);
    }
  };

  // Keep marker/circle in sync with inputs (manual entry, GPS button, radius buttons)
  useEffect(() => {
    if (!mapRef.current) return;
    void import('leaflet').then((mod) => syncLayers((mod as any).default || mod));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latitude, longitude, radiusMeters]);

  // Re-center when coordinates come from outside the map (GPS button / typing / search)
  const lastCenterRef = useRef<string>('');
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !hasCoords(latitude, longitude)) return;
    const key = `${latitude},${longitude}`;
    if (key === lastCenterRef.current) return;
    lastCenterRef.current = key;
    if (!map.getBounds().contains([latitude as number, longitude as number])) {
      map.setView([latitude as number, longitude as number], Math.max(map.getZoom(), 16));
    }
  }, [latitude, longitude]);

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=tr&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const list = await res.json();
      if (!Array.isArray(list) || list.length === 0) {
        setSearchError('Adres bulunamadı. Daha ayrıntılı yazmayı deneyin (mahalle, ilçe, il).');
        return;
      }
      const lat = Number(Number(list[0].lat).toFixed(6));
      const lon = Number(Number(list[0].lon).toFixed(6));
      onChangeRef.current(lat, lon);
      mapRef.current?.setView([lat, lon], 17);
    } catch {
      setSearchError('Adres araması yapılamadı.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleSearch();
            }
          }}
          placeholder="Adres ara (ör. Atatürk Cad. 10, Kadıköy, İstanbul)"
          className="flex-1 px-2 py-1 text-xs border border-slate-200 rounded-md bg-white"
        />
        <button
          type="button"
          onClick={() => void handleSearch()}
          disabled={searching}
          className="px-2 py-1 text-xs rounded-md bg-slate-700 text-white hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1"
        >
          <Search className="w-3 h-3" /> {searching ? 'Aranıyor…' : 'Ara'}
        </button>
      </div>
      {searchError && <p className="text-[10px] text-red-600">{searchError}</p>}
      {mapError ? (
        <p className="text-[11px] text-amber-700">{mapError}</p>
      ) : (
        <div
          ref={containerRef}
          className="w-full h-56 rounded-lg border border-slate-300 overflow-hidden z-0"
          data-testid="geofence-map"
        />
      )}
      <p className="text-[10px] text-slate-500">
        Haritada şirketin üzerine tıklayın. Yeşil daire, personelin giriş yapabileceği alanı gösterir.
        Kaydetmek için alttaki "Ayarları Kaydet" düğmesine basın.
      </p>
    </div>
  );
};
