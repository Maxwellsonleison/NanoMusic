# Natural Earth data

`earth-land-points.bin` is generated from Natural Earth 1:10m Land, version 5.1.1.

- Source: https://www.naturalearthdata.com/downloads/10m-physical-vectors/
- GeoJSON mirror: https://github.com/nvkelso/natural-earth-vector
- License: public domain — https://www.naturalearthdata.com/about/terms-of-use/

Regenerate with:

```powershell
node scripts/generate-earth-land-points.mjs C:\path\to\ne_10m_land.geojson src\assets\earth-land-points.bin
```
