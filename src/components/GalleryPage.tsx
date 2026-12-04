import { useState, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_GALLERY_ALBUMS, type GalleryAlbum, type GalleryItem } from '../data/gallery';
import { fetchGalleryData, getCachedGalleryData } from '../lib/galleryCache';
import { getPreviewImageUrl } from '../lib/imagePreview';
import './GalleryPage.css';

interface GalleryPageProps {
  initialAlbum?: string;
}

export function GalleryPage({ initialAlbum }: GalleryPageProps) {
  const initialCache = getCachedGalleryData();
  const [albums, setAlbums] = useState<GalleryAlbum[]>(() => initialCache?.albums ?? DEFAULT_GALLERY_ALBUMS);
  const [activeAlbumId, setActiveAlbumId] = useState<string>(() => initialAlbum || 'all');
  const [loading, setLoading] = useState(() => !initialCache);
  const [syncSource, setSyncSource] = useState<'github' | 'local' | 'fallback'>(() => initialCache?.source ?? 'fallback');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [rawFallbackImages, setRawFallbackImages] = useState<Record<string, boolean>>({});
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  // Folder <-> album transitions: `leavingTo` is set while the current view animates out.
  const [leavingTo, setLeavingTo] = useState<string | null>(null);
  // Entrance animations only after in-page navigation; the first render rides App's page transition.
  const [hasNavigated, setHasNavigated] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const match = window.location.pathname.replace(/\/+$/, '').match(/^\/gallery\/([^/]+)$/i);
      setActiveAlbumId(match ? decodeURIComponent(match[1]) : 'all');
      setSelectedIndex(null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (getCachedGalleryData()) {
      setLoading(false);
      return;
    }
    let active = true;

    fetchGalleryData()
      .then((data) => {
        if (!active) return;
        setAlbums(data.albums);
        setSyncSource(data.source);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // null = folder index; otherwise the folder that is open
  const openAlbum = useMemo(() => {
    if (activeAlbumId === 'all') return null;
    return albums.find((a) => a.id.toLowerCase() === activeAlbumId.toLowerCase()) ?? null;
  }, [albums, activeAlbumId]);

  const flatPhotos = useMemo(() => {
    if (!openAlbum) return [] as Array<GalleryItem & { albumName: string }>;
    return openAlbum.items.map((item) => ({ ...item, albumName: openAlbum.name }));
  }, [openAlbum]);

  const flatIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    flatPhotos.forEach((p, idx) => {
      map.set(`${p.id}::${p.src}`, idx);
    });
    return map;
  }, [flatPhotos]);

  const selectedPhoto = selectedIndex !== null ? flatPhotos[selectedIndex] ?? null : null;

  useEffect(() => {
    if (selectedIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedIndex(null);
      } else if (e.key === 'ArrowRight') {
        setSelectedIndex((prev) => (prev === null ? null : (prev + 1) % flatPhotos.length));
      } else if (e.key === 'ArrowLeft') {
        setSelectedIndex((prev) => (prev === null ? null : (prev - 1 + flatPhotos.length) % flatPhotos.length));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIndex, flatPhotos.length]);

  const handleSelectAlbum = (albumId: string) => {
    setActiveAlbumId(albumId);
    setSelectedIndex(null);
    const nextPath = albumId === 'all' ? '/gallery' : `/gallery/${encodeURIComponent(albumId)}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const navigateTo = (albumId: string) => {
    if (leavingTo !== null) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      handleSelectAlbum(albumId);
      return;
    }
    setLeavingTo(albumId);
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      setHasNavigated(true);
      setLeavingTo(null);
      handleSelectAlbum(albumId);
    }, albumId === 'all' ? 220 : 420);
  };

  const viewKey = openAlbum?.id ?? 'all';
  const enterClass = hasNavigated ? ' gallery-enter' : '';

  const totalCount = albums.reduce((sum, album) => sum + album.items.length, 0);
  const syncLabel = loading
    ? '• syncing...'
    : syncSource === 'github'
      ? '• live'
      : syncSource === 'local'
        ? '• local'
        : '• offline fallback';

  return (
    <div className="page-view-container">
      <header className="page-header">
        <span className="page-label">
          isaiahscape // private-photos{openAlbum ? `/${openAlbum.folder}` : ''} {syncLabel}
        </span>
        <h1 key={`title-${viewKey}`} className={`page-title${enterClass}`}>{openAlbum ? `${openAlbum.name.toLowerCase()}.` : 'gallery.'}</h1>
        <p key={`desc-${viewKey}`} className={`page-description-sub${enterClass}`}>
          {openAlbum ? (
            openAlbum.description
          ) : (
            <>
              Street photography, portraits, 3D renders, and visual studies served securely from{' '}
              <code>isaiahscape/private-photos</code>. {albums.length} folders, {totalCount} frames.
            </>
          )}
        </p>

        {openAlbum && (
          <nav className={`gallery-breadcrumb${enterClass}`} aria-label="Gallery location">
            <button type="button" className="gallery-breadcrumb-link" onClick={() => navigateTo('all')}>
              ← gallery
            </button>
            <span aria-hidden="true">/</span>
            <span className="gallery-breadcrumb-current">{openAlbum.name.toLowerCase()}</span>
            <span className="project-category-tag" style={{ marginLeft: 'auto' }}>
              {openAlbum.items.length} {openAlbum.items.length === 1 ? 'FRAME' : 'FRAMES'}
            </span>
          </nav>
        )}
      </header>

      {!openAlbum ? (
        <div className={`gallery-folder-grid${leavingTo !== null ? ' gallery-folder-grid--leaving' : ''}`}>
          {albums.map((album, folderIdx) => {
            const previews = album.items.slice(0, 3);
            // Draw back-to-front so the first photo sits on top of the stack.
            const sheets = [0, 1, 2].map((slot) => previews[2 - slot] ?? null);
            return (
              <button
                key={album.id}
                type="button"
                className={`gallery-folder${enterClass}${leavingTo === album.id ? ' gallery-folder--opening' : ''}`}
                style={{ '--i': folderIdx } as CSSProperties}
                onClick={() => navigateTo(album.id)}
                aria-label={`Open ${album.name} folder, ${album.items.length} frames`}
              >
                <div className="gallery-folder-visual" aria-hidden="true">
                  <div className="gallery-folder-back" />
                  {sheets.map((item, slot) => (
                    <div
                      key={slot}
                      className={`gallery-folder-sheet gallery-folder-sheet--${slot}${item ? '' : ' gallery-folder-sheet--empty'}`}
                    >
                      {item && !failedImages[item.src] && (() => {
                        // Same 640w preview the open folder uses, so it is already cached.
                        const optimizedSrc = getPreviewImageUrl(item.src, 640);
                        const useRaw = Boolean(rawFallbackImages[item.src]) || optimizedSrc === item.src;
                        return (
                          <img
                            src={useRaw ? item.src : optimizedSrc}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            onError={() => {
                              if (!useRaw) {
                                setRawFallbackImages((prev) => ({ ...prev, [item.src]: true }));
                              } else {
                                setFailedImages((prev) => ({ ...prev, [item.src]: true }));
                              }
                            }}
                          />
                        );
                      })()}
                    </div>
                  ))}
                  <div className="gallery-folder-front">
                    <span className="gallery-folder-count">
                      {album.items.length} {album.items.length === 1 ? 'FRAME' : 'FRAMES'}
                    </span>
                    <span className="gallery-folder-arrow">↗</span>
                  </div>
                </div>
                <div className="gallery-folder-meta">
                  <span className="gallery-folder-name">{album.name.toLowerCase()}</span>
                  <span className="gallery-folder-desc">{album.description}</span>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <section
          id={openAlbum.id}
          className={leavingTo !== null ? 'gallery-album--leaving' : undefined}
          style={{ width: '100%', paddingTop: '8px' }}
        >
          {openAlbum.items.length > 0 ? (
            <div className="masonry-grid">
              {openAlbum.items.map((item, itemIdx) => {
                const flatIdx = flatIndexMap.get(`${item.id}::${item.src}`) ?? -1;
                const optimizedSrc = getPreviewImageUrl(item.src, 640);
                const useRaw = Boolean(rawFallbackImages[item.src]) || optimizedSrc === item.src;
                const previewSrc = useRaw ? item.src : optimizedSrc;
                const isFailed = Boolean(failedImages[item.src]);

                return (
                  <div
                    key={item.id}
                    className={`photo-card-wrapper masonry-item${enterClass}`}
                    onClick={() => {
                      if (!isFailed && flatIdx >= 0) setSelectedIndex(flatIdx);
                    }}
                    style={{ cursor: isFailed ? 'default' : 'pointer', '--i': Math.min(itemIdx, 9) } as CSSProperties}
                  >
                    <div className="photo-frame masonry-frame">
                      {!isFailed ? (
                        <img
                          src={previewSrc}
                          alt={item.alt || item.title}
                          className="gallery-photo lazy-img lazy-img--loaded"
                          loading="lazy"
                          decoding="async"
                          onError={() => {
                            if (!useRaw) {
                              setRawFallbackImages((prev) => ({ ...prev, [item.src]: true }));
                            } else {
                              setFailedImages((prev) => ({ ...prev, [item.src]: true }));
                            }
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            minHeight: '200px',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '20px',
                            textAlign: 'center',
                            gap: '6px',
                            color: 'var(--text-muted)',
                            fontFamily: 'var(--mono)',
                            fontSize: '11px',
                          }}
                        >
                          <span>{item.title}</span>
                          <span style={{ opacity: 0.7 }}>Requires GITHUB_PHOTOS_TOKEN</span>
                        </div>
                      )}
                      <div className="photo-overlay"></div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 8px 4px',
                        gap: '8px',
                      }}
                    >
                      <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-dark)' }}>
                        {item.title}
                      </span>
                      {item.metadata?.model && (
                        <span
                          style={{
                            fontFamily: 'var(--mono)',
                            fontSize: '10px',
                            color: 'var(--text-muted)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.metadata.model}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rom-info-card">
              <p className="body-para" style={{ fontSize: '14px' }}>
                {syncSource === 'fallback' ? (
                  <>
                    Frames for <strong>{openAlbum.name}</strong> sync live from{' '}
                    <code>isaiahscape/private-photos</code> when <code>GITHUB_PHOTOS_TOKEN</code> is set (or from{' '}
                    <code>~/Downloads/private-photos</code> locally).
                  </>
                ) : (
                  <>
                    No image frames matched <strong>{openAlbum.name}</strong> in{' '}
                    <code>isaiahscape/private-photos</code> ({syncSource}).
                  </>
                )}
              </p>
            </div>
          )}
        </section>
      )}

      {/* Lightbox Modal with EXIF Details */}
      {selectedPhoto &&
        createPortal(
          <div className="photo-lightbox-overlay" onClick={() => setSelectedIndex(null)}>
            <div
              className="lightbox-content"
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                maxWidth: '1040px',
                width: '92vw',
              }}
            >
              <img
                src={selectedPhoto.src}
                alt={selectedPhoto.alt || selectedPhoto.title}
                className="lightbox-img"
                style={{ maxHeight: '72vh', objectFit: 'contain' }}
              />

              <div
                style={{
                  background: 'var(--card-bg-opaque, rgba(16, 16, 20, 0.92))',
                  border: 'none',
                  borderRadius: '16px',
                  padding: '14px 18px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-dark)' }}>
                    {selectedPhoto.title}
                  </span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: '11px', color: 'var(--text-muted)' }}>
                    {[
                      selectedPhoto.albumName,
                      selectedPhoto.metadata?.make && selectedPhoto.metadata?.model
                        ? `${selectedPhoto.metadata.make} ${selectedPhoto.metadata.model}`
                        : selectedPhoto.metadata?.model,
                      selectedPhoto.metadata?.lens,
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                  </span>
                </div>

                {selectedPhoto.metadata && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {[
                      selectedPhoto.metadata.focalLength,
                      selectedPhoto.metadata.aperture,
                      selectedPhoto.metadata.shutterSpeed,
                      selectedPhoto.metadata.iso,
                      selectedPhoto.metadata.dimensions,
                      selectedPhoto.metadata.dateTaken,
                    ]
                      .filter(Boolean)
                      .map((spec, idx) => (
                        <span key={idx} className="tech-tag">
                          {spec}
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {flatPhotos.length > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    className="filter-btn"
                    onClick={() =>
                      setSelectedIndex((prev) =>
                        prev === null ? 0 : (prev - 1 + flatPhotos.length) % flatPhotos.length
                      )
                    }
                  >
                    ← PREV
                  </button>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: '11px', color: '#fff' }}>
                    {(selectedIndex ?? 0) + 1} / {flatPhotos.length}
                  </span>
                  <button
                    className="filter-btn"
                    onClick={() =>
                      setSelectedIndex((prev) => (prev === null ? 0 : (prev + 1) % flatPhotos.length))
                    }
                  >
                    NEXT →
                  </button>
                </div>
              )}

              <button className="lightbox-close-btn" onClick={() => setSelectedIndex(null)} aria-label="Close lightbox">
                ×
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
