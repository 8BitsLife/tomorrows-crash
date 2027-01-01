export interface Sample { id: string; title: string; place: string; video: string; data: string; by: string; link: string; speedup?: number }
const clip = (id: number, file: number) => ({ video: `https://videos.pexels.com/video-files/${id}/${file}_1280_720_60fps.mp4`, by: 'shox on Pexels', link: `https://www.pexels.com/video/${id}/`, place: 'Wrocław, Poland' })
/** The first one opens from the start screen. */
export const SAMPLES: Sample[] = [
  { id: 'rush', title: 'Zebra crossing at rush hour', data: 'samples/rush.json', ...clip(37252001, 15781311) },
  { id: 'junction', title: 'Six-lane junction', data: 'samples/junction.json', ...clip(37247590, 15779231) },
  { id: 'zebra', title: 'Fast road, four minutes', data: 'samples/zebra.json', ...clip(37252006, 15781291) },
  { id: 'yield', title: 'One car, one walker', data: 'samples/yield.json', ...clip(37247585, 15779255) },
]
