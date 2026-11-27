//! Port of src/lib/gmb-grid.ts: grid points around a business for the local rank tracker.

use serde_json::{Value, json};

fn to_meters(v: f64, unit: &str) -> f64 {
    match unit {
        "mi" => v * 1609.344,
        "km" => v * 1000.0,
        _ => v,
    }
}

/// `Number(x.toFixed(6))`
pub fn fix6(x: f64) -> f64 {
    crate::js::to_fixed(x, 6).parse().unwrap_or(x)
}

pub fn offset(lat: f64, lng: f64, d_north_m: f64, d_east_m: f64) -> (f64, f64) {
    let d_lat = d_north_m / 111320.0;
    let d_lng = d_east_m / (111320.0 * (lat * std::f64::consts::PI / 180.0).cos());
    (fix6(lat + d_lat), fix6(lng + d_lng))
}

pub fn point_in_polygon(p: (f64, f64), poly: &[(f64, f64)]) -> bool {
    let mut inside = false;
    let mut k = poly.len().wrapping_sub(1);
    for i in 0..poly.len() {
        let (xi, yi) = poly[i];
        let (xk, yk) = poly[k];
        if (yi > p.1) != (yk > p.1) && p.0 < ((xk - xi) * (p.1 - yi)) / (yk - yi) + xi {
            inside = !inside;
        }
        k = i;
    }
    inside
}

fn pt(lat: f64, lng: f64) -> Value {
    json!({ "lat": crate::db::num(lat), "lng": crate::db::num(lng), "enabled": true })
}

/// `generateGrid(lat, lng, config)` → `[{lat, lng, enabled}]`.
pub fn generate(lat: f64, lng: f64, c: &Value) -> Vec<Value> {
    let n = |k: &str, d: f64| -> f64 {
        if c[k].is_null() {
            d
        } else {
            crate::js::number(&c[k])
        }
    };
    let unit = c["unit"].as_str().unwrap_or("");
    let shape = c["shape"].as_str().unwrap_or("");
    let poly: Vec<(f64, f64)> = crate::js::arr(&c["polygon"])
        .iter()
        .map(|p| (crate::js::number(&p[0]), crate::js::number(&p[1])))
        .collect();
    let mut pts = Vec::new();
    if shape == "polygon" && !poly.is_empty() {
        let fold = |f: fn(f64, f64) -> f64, init: f64, sel: fn(&(f64, f64)) -> f64| {
            poly.iter().map(sel).fold(init, f)
        };
        let (min_lat, max_lat) = (
            fold(f64::min, f64::INFINITY, |p| p.0),
            fold(f64::max, f64::NEG_INFINITY, |p| p.0),
        );
        let (min_lng, max_lng) = (
            fold(f64::min, f64::INFINITY, |p| p.1),
            fold(f64::max, f64::NEG_INFINITY, |p| p.1),
        );
        if c["polygonMode"] == "random" {
            let want = n("randomCount", 25.0);
            let mut tries = 0;
            while (pts.len() as f64) < want && tries < 20000 {
                tries += 1;
                let p = (
                    min_lat + rand::random::<f64>() * (max_lat - min_lat),
                    min_lng + rand::random::<f64>() * (max_lng - min_lng),
                );
                if point_in_polygon(p, &poly) {
                    pts.push(pt(fix6(p.0), fix6(p.1)));
                }
            }
            return pts;
        }
        let step = to_meters(n("spacing", f64::NAN), unit);
        let d_lat = step / 111320.0;
        if d_lat.is_nan() || d_lat <= 0.0 {
            return pts;
        }
        let mut la = min_lat;
        while la <= max_lat {
            let d_lng = step / (111320.0 * (la * std::f64::consts::PI / 180.0).cos());
            let mut lo = min_lng;
            while lo <= max_lng && d_lng > 0.0 {
                if point_in_polygon((la, lo), &poly) {
                    pts.push(pt(fix6(la), fix6(lo)));
                }
                lo += d_lng;
            }
            la += d_lat;
        }
        pts.truncate(400);
        return pts;
    }
    let size = n("size", f64::NAN);
    let size = if size.is_finite() {
        size.trunc() as i64
    } else {
        0
    };
    let count = size.clamp(1, 25);
    let half = (count - 1) as f64 / 2.0;
    let radius_mode = crate::util::truthy(&c["radiusMode"]);
    let step = if radius_mode {
        if count > 1 {
            to_meters(n("radius", f64::NAN), unit) / half
        } else {
            0.0
        }
    } else {
        to_meters(n("spacing", f64::NAN), unit)
    };
    let r = if radius_mode {
        to_meters(n("radius", f64::NAN), unit)
    } else {
        step * half
    };
    for i in 0..count {
        for k in 0..count {
            let dn = (i as f64 - half) * step;
            let de = (k as f64 - half) * step;
            if shape == "circle" && (dn * dn + de * de).sqrt() > r + 1.0 {
                continue;
            }
            let (a, b) = offset(lat, lng, dn, de);
            pts.push(pt(a, b));
        }
    }
    pts
}

pub fn distance_m(a: (f64, f64), b: (f64, f64)) -> f64 {
    let r = 6371000.0;
    let to_r = |d: f64| d * std::f64::consts::PI / 180.0;
    let d_lat = to_r(b.0 - a.0);
    let d_lng = to_r(b.1 - a.1);
    let h = (d_lat / 2.0).sin().powi(2)
        + to_r(a.0).cos() * to_r(b.0).cos() * (d_lng / 2.0).sin().powi(2);
    2.0 * r * h.sqrt().asin()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn square_grid() {
        let g = generate(
            40.0,
            -74.0,
            &json!({"shape":"square","size":3,"spacing":1,"unit":"km","radiusMode":false,"radius":0}),
        );
        assert_eq!(g.len(), 9);
        assert_eq!(g[4], json!({"lat":40,"lng":-74,"enabled":true}));
        let c = generate(
            40.0,
            -74.0,
            &json!({"shape":"circle","size":3,"spacing":1,"unit":"km"}),
        );
        assert_eq!(c.len(), 5);
        assert!(point_in_polygon(
            (0.5, 0.5),
            &[(0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 0.0)]
        ));
    }
}
