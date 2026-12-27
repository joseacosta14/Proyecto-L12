/**
 * Rubros: los segmentos UNSPSC (los dos primeros dígitos del código del
 * catálogo de la DNCP). El catálogo nivel 5 de la DNCP extiende el UNSPSC
 * ("56101502-9996" = UNSPSC 56101502, sofás), así que el segmento sale del
 * mismo código.
 */
export const SEGMENTOS: Record<string, string> = {
  "10": "plantas y animales vivos",
  "11": "minerales, textiles y materias primas no comestibles",
  "12": "químicos",
  "13": "resinas, cauchos y elastómeros",
  "14": "papel",
  "15": "combustibles y lubricantes",
  "20": "maquinaria de minería y perforación",
  "21": "maquinaria agrícola y forestal",
  "22": "maquinaria de construcción",
  "23": "maquinaria industrial",
  "24": "manejo y almacenamiento de materiales",
  "25": "vehículos y sus repuestos",
  "26": "generación y distribución de energía",
  "27": "herramientas",
  "30": "componentes y materiales de construcción",
  "31": "componentes de manufactura",
  "32": "componentes electrónicos",
  "39": "sistemas eléctricos e iluminación",
  "40": "climatización, plomería y distribución de fluidos",
  "41": "equipos de laboratorio y medición",
  "42": "equipos y suministros médicos",
  "43": "informática y telecomunicaciones",
  "44": "equipos y útiles de oficina",
  "45": "imprenta, fotografía y audiovisuales",
  "46": "defensa, seguridad y vigilancia",
  "47": "equipos y suministros de limpieza",
  "48": "maquinaria para servicios (cocina, gastronomía, venta)",
  "49": "deportes y recreación",
  "50": "alimentos y bebidas",
  "51": "medicamentos y productos farmacéuticos",
  "52": "electrodomésticos y artículos para el hogar",
  "53": "ropa, calzado y cuidado personal",
  "54": "relojería y joyería",
  "55": "publicaciones",
  "56": "muebles y mobiliario",
  "57": "inmuebles (catálogo de la DNCP)",
  "60": "instrumentos musicales, juegos y material educativo",
  "64": "instrumentos financieros",
  "70": "servicios agrícolas, pesqueros y forestales",
  "71": "servicios de minería, petróleo y gas",
  "72": "construcción y mantenimiento de edificios e infraestructura",
  "73": "servicios de producción industrial",
  "76": "servicios de limpieza industrial",
  "77": "servicios ambientales",
  "78": "transporte, almacenaje y correo",
  "80": "servicios de gestión y administración",
  "81": "servicios de ingeniería, investigación y tecnología",
  "82": "servicios editoriales, de diseño y publicidad",
  "83": "servicios públicos (agua, energía, telecomunicaciones)",
  "84": "servicios financieros y seguros",
  "85": "servicios de salud",
  "86": "educación y capacitación",
  "90": "viajes, alimentación, alojamiento y entretenimiento",
  "91": "servicios personales y domésticos",
  "92": "defensa nacional, orden público y seguridad",
  "93": "servicios políticos y cívicos",
  "94": "organizaciones y clubes",
  "95": "terrenos y edificios",
};

/** Lista legible de rubros, con a lo sumo `max` nombres. */
export function listaSegmentos(ss: string[], max = 4): string {
  const n = ss.slice(0, max).map(nombreSegmento);
  return ss.length > max ? `${n.join(", ")} y ${ss.length - max} rubro(s) más` : n.join(", ");
}

export const nombreSegmento = (s: string) => SEGMENTOS[s] ? `${SEGMENTOS[s]} (${s})` : `segmento ${s}`;
