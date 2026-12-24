// Every recording the reveal is made of. SOURCES.md next to the sound files tells who made them and who checked the
// licence. To swap one, change it here and render again.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const commit = "440300901dfe9275fd84e0b7763af1f8443ae62e"
const vsco = (path: string, sha256: string) => ({
  url: `https://raw.githubusercontent.com/sgossner/VSCO-2-CE/${commit}/${encodeURI(path).replaceAll("#", "%23")}`,
  sha256,
})

export const sources = {
  trumpetF3: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_F2_v3_rr1.wav",
    "31992fbdf596d77e9464dc57166718389f13870f8b9b1f1e83380f5ec2217c87",
  ),
  trumpetA3: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_A2_v3_rr1.wav",
    "6c331fb59ab6668e4f77ce59c19445fc52d1082f376df853c9282ed518205a5f",
  ),
  trumpetC4: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_C3_v3_rr1.wav",
    "4a55ab4d867cfa3499fbcf1c5d8d530f757621a9979aee5b46d3fd69a2931c99",
  ),
  trumpetDs4: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_D#3_v3_rr1.wav",
    "8cf8ffb7948c8d787fa9dd2469ff7fc60ad26f079721ed038c9d6a9d6b402318",
  ),
  trumpetG4: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_G3_v3_rr1.wav",
    "e916631d4ef5c7d2afa356b76cb0d3a18ba2702d1229535edf4fb6d73c2e521c",
  ),
  trumpetAs4: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_A#3_v3_rr1.wav",
    "c931621fae92e22cc73ee43924c0d30ee629764bb37c30cc427b59411198461d",
  ),
  trumpetD5: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_D4_v3_rr1.wav",
    "71d77fc5c3c43b9453f17293c6039bf8554dec6581ca15c14c45893f8bc57566",
  ),
  trumpetF5: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_F4_v3_rr1.wav",
    "4138d1dc994d485f8b7deecbe7811c2152006d5e8cde8d4c1256c72be7179af3",
  ),
  trumpetA5: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_A4_v3_rr1.wav",
    "0cd9d6d4dedadc6bfb9625045e632f84f6cd7b2a005f72b7efd198e5b0571172",
  ),
  trumpetC6: vsco(
    "Brass/Trumpet/sus/Sum_SHTrumpet_sus_C5_v3_rr1.wav",
    "ba7dc7050f277c5bba6c59a6dd330c2d50e29dc1d97bd19fb6bcbba4a8cad4d5",
  ),
  trumpetShortA3: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_A2_v3_rr1.wav",
    "cc991b1ef7e436ad472a118696dcb069127bae73733091c0bd358b5a99ddfe0f",
  ),
  trumpetShortDs4: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_D#3_v3_rr1.wav",
    "04d9ce75dcb30cd9ff32cf6b6cd1b4dcf756e6c99acfe9e4dbe3cdead7a1ac0c",
  ),
  trumpetShortG4: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_G3_v3_rr1.wav",
    "fc88e87885839b5fb45e2fb63cc70afef0b3c0f13c129c7d0ee4aee3458f293d",
  ),
  trumpetShortAs4: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_A#3_v3_rr1.wav",
    "24860bfae8f7825130698c1ea73e129c63d8c817edf59c57c99a9116fe11f024",
  ),
  trumpetShortD5: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_D4_v3_rr1.wav",
    "7dcf2aec74e544c9cd139e2713c8a8bf358c26633b2fb3be254e998a0b010df9",
  ),
  trumpetShortF5: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_F4_v3_rr1.wav",
    "437da7831e11cab33263eadefc015b8eea4cd3fad81ebcdea6597b50198d4520",
  ),
  trumpetShortA5: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_A4_v3_rr1.wav",
    "e73b02d4a76541915c2b4806659e6a5946bdba4a3ce2b43572cf4437aeb0d62e",
  ),
  trumpetShortC6: vsco(
    "Brass/Trumpet/stac/Sum_SHTrumpet_stac_C5_v3_rr1.wav",
    "9a66e31c9417825230870e5de2668363a374d0780a06d23b388f096273ee237b",
  ),
  tromboneAs2: vsco(
    "Brass/Tenor Trombone/stac/tenortbn_stac_A#1_v4_rr1.wav",
    "5f825bebf5638d1216e50bcad6a265628fc8472e10c52808319a6d0544f75ea5",
  ),
  tromboneF3: vsco(
    "Brass/Tenor Trombone/stac/tenortbn_stac_F2_v4_rr1.wav",
    "378b9f790ef731c18f9c8468faf973b0e848b8ff797795681d20812abbb25674",
  ),
  tromboneAs3: vsco(
    "Brass/Tenor Trombone/stac/tenortbn_stac_A#2_v4_rr1.wav",
    "27829f7d7a636ef38df6129a83f3eff92f3a5058297a1a49d028464dc2f9d0bb",
  ),
  tromboneD4: vsco(
    "Brass/Tenor Trombone/stac/tenortbn_stac_D3_v4_rr1.wav",
    "15fc0a2625e4cf3f6f55b4d4e251bb445d52bda4c1b59be49f816168ceec22fb",
  ),
  tromboneF4: vsco(
    "Brass/Tenor Trombone/stac/tenortbn_stac_F3_v4_rr1.wav",
    "bc3ba076da4ae7a1a7e528daa7906faa2507c86754d0478965d59e8cb0ea1d95",
  ),
  hornD3: vsco(
    "Brass/F Horn/sus/MOHorn_sus_D2_v4_1.wav",
    "0acdf87ea416c52dd5178a62279f03b2014f32c98a6a2ea517a481c7365cf292",
  ),
  hornF3: vsco(
    "Brass/F Horn/sus/MOHorn_sus_F2_v3_1.wav",
    "87351ffabbfb953553edb38d0f53c5f2a3f95a9085024461346ea977afb296bc",
  ),
  hornA3: vsco(
    "Brass/F Horn/sus/MOHorn_sus_A2_v3_1.wav",
    "7ca89d390ac4f9d680d8052a0df0adac9051d844f6fca9154f29cc7aa8b4095a",
  ),
  hornC4: vsco(
    "Brass/F Horn/sus/MOHorn_sus_C3_v4_1.wav",
    "e8668437838648d4cb6a0fd9e7b207de399bfb87ab1e0e025b5d14e3175aff7d",
  ),
  hornD5: vsco(
    "Brass/F Horn/sus/MOHorn_sus_D4_v1_1.wav",
    "2866520e737f3826ee9f53693f148109a9cc2d2e54235db0b92f78b2c100b8f7",
  ),
  tubaDs2: vsco(
    "Brass/Tuba/sus/Tuba3_sus_D#1_v3_rr1_Mid.wav",
    "c267f4e366f2521b4a00b3e99de648441928fa84998f882d31aa80be30f4a360",
  ),
  tubaF2: vsco(
    "Brass/Tuba/sus/Tuba3_sus_F1_v3_rr1_Mid.wav",
    "f1e7a7834d7e1bc906cad605507d83876b52becc707cb0d77ef3dbd629ffe4cf",
  ),
  tubaAs2: vsco(
    "Brass/Tuba/sus/Tuba3_sus_A#1_v3_rr1_Mid.wav",
    "b69c9899debceb9f37ada54bc85f5fba9df5e7c8dc85356e5c01091383b77a0a",
  ),
  violaB3: vsco(
    "Strings/Viola Section/susvib/ViolaEns_susvib_B2_v2_1.wav",
    "edc77038a83f47cf49296c0009fdac23cb5ade3133a2beabd0d2d1f591ccf3cb",
  ),
  violaD4: vsco(
    "Strings/Viola Section/susvib/ViolaEns_susvib_D3_v2_1.wav",
    "f941028c5d5e854b4391669056f0f639799f80ac7c8da3939c7788b1a394d16c",
  ),
  violaF4: vsco(
    "Strings/Viola Section/susvib/ViolaEns_susvib_F3_v2_1.wav",
    "d281171e60b852451deecce57a6f5e9b623eea9632916336324c52c4ada6c750",
  ),
  violaA4: vsco(
    "Strings/Viola Section/susvib/ViolaEns_susvib_A3_v2_1.wav",
    "35984c7bfffe781d8e33bee045f66427a827794ff5c53c3d3bb82baeee3272dd",
  ),
  violinFs4: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_F#3_v2.wav",
    "d7bc6b4c259b9543de4fe66228ee107205b8f539c8d7c1de71f5781d45a14fc7",
  ),
  violinA4: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_A3_v2.wav",
    "3fc4a9e22037643fce11e755da72c61c664893f83e637c24a7b5c2d3824ab986",
  ),
  violinC5: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_C4_v2.wav",
    "5857387b40c412f756ef281c1171247664432a4e5078c98142d595d15cd92ef9",
  ),
  violinE5: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_E4_v2.wav",
    "030c09a631ebbc7304fc0b47bb5c346cd646e7451d9fdc531870f2534c60d9e9",
  ),
  violinG5: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_G4_v2.wav",
    "a1d6d5a0397541692e2f88a0cd9820eabe90407784ee631aa3bfa74772637a65",
  ),
  violinB5: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_B4_v2.wav",
    "bdb85532f47e4ebd681f9617a415116e7e5aeb786dce2eeab5ab9b93c1b31644",
  ),
  violinD6: vsco(
    "Strings/Violin Section/susVib/VlnEns_susVib_D5_v2.wav",
    "0c2ca9de723bed0a0968e32126b934f778cd678b367a29e7fde91004daf84daf",
  ),
  harpA4: vsco(
    "Strings/Harp/KSHarp_A4_mf.wav",
    "3665f3975cad4a33f46784aa4f896f4b4319ba2b7831e892d975bc38c9f09f23",
  ),
  harpD4: vsco(
    "Strings/Harp/KSHarp_D4_mf.wav",
    "ebfde8aab4411019e37e3426f4dd88d6a52a38c2d0261d7f10ec63d8ff584dc7",
  ),
  harpF4: vsco(
    "Strings/Harp/KSHarp_F4_mf.wav",
    "db27ebbb37334c10e06f2ae63f4d9ff555e4d11704fcc6f0bcf503863867e577",
  ),
  harpC5: vsco(
    "Strings/Harp/KSHarp_C5_mf.wav",
    "7c8b862f6fd3f1442ed87537af976d84bda8c05a5b4900e8907d570b5202a517",
  ),
  harpE5: vsco(
    "Strings/Harp/KSHarp_E5_mf.wav",
    "95dd9ddb0bd15bee7687906e00f25aafcaa43020cc9501f0e8b6cabf0e9a53ec",
  ),
  harpG5: vsco(
    "Strings/Harp/KSHarp_G5_mf.wav",
    "f2004dfc617997fbabc6f849add2af06f4f859361c44a8fca0f993dc7f999540",
  ),
  harpB5: vsco(
    "Strings/Harp/KSHarp_B5_mf.wav",
    "f2757b674c6b7301bed52e17a1ae3e3d34d628b3f7edc5773ebb25798d2541f7",
  ),
  harpD6: vsco(
    "Strings/Harp/KSHarp_D6_mf.wav",
    "b040b61fb279efa1a9b9c60dcbd8626a37f57ffb30f3b50747a2123ee4db5bd2",
  ),
  harpF6: vsco(
    "Strings/Harp/KSHarp_F6_mf.wav",
    "7cf4c012542df737be39900af262fdd980681956e734f43af106718184f34213",
  ),
  glockG5: vsco(
    "Percussion/Glock/glock_medium_G4.wav",
    "6c4649b13e24fa01e4634edad8fe8edf18aef33facc5d49fe53097b376bac4da",
  ),
  glockC6: vsco(
    "Percussion/Glock/glock_medium_C5.wav",
    "635f898e0bcb6975b96b18efd9c896f6f1b97ff12174a339ada4814e49675660",
  ),
  glockG6: vsco(
    "Percussion/Glock/glock_medium_G5.wav",
    "7045c0ef7260e2f1ad11a64406cf7575ed898d1207a91104d33d78caefac63e4",
  ),
  glockC7: vsco(
    "Percussion/Glock/glock_medium_C6.wav",
    "e942cbf502cf6731df2925945fe3234c876cb63f047d91007b6929887f9e4904",
  ),
  glockG7: vsco(
    "Percussion/Glock/glock_medium_G6.wav",
    "a2ba94e59119cd5272c1161fc8b8fbfb94c7b44de45a9a6cc5973b1c332103af",
  ),
  bellC5: vsco(
    "Percussion/TB_hit_C5_v4_rr1.wav",
    "aba6ebfb36eed049d211ab86c8caa6e8dbaf292db57a2d269306c6aecb2a3ab2",
  ),
  bellG4: vsco(
    "Percussion/TB_hit_G4_v4_rr1.wav",
    "de3df68f1dd86e71819de9c3a8284d5b5b11650e6f1c37483f505f86aa07cf68",
  ),
  timpaniD: vsco(
    "Percussion/Timpani/Timpani3_Hit_v4_rr2_Sum.wav",
    "cd85951fa4e74ce9128bc10c58365538b041d71dd28de21ac21048ab7a8f37dd",
  ),
  timpaniE: vsco(
    "Percussion/Timpani/Timpani4_Hit_v4_rr2_Sum.wav",
    "fa78ee249f1011bf5a66522bfa8387eb0cc952a637701fc924ed98e0a9b51600",
  ),
  timpaniA: vsco(
    "Percussion/Timpani/Timpani2_Hit_v4_rr1_Sum.wav",
    "b737b4bde0c2f54f57866ea7cdce79bc2e67162e37906a6820614fbc57324940",
  ),
  timpaniRoll: vsco(
    "Percussion/Timpani/Rolls/Timpani3_Roll_v5_rr1_Sum.wav",
    "423a57aaab07fe6e406a7e066ba78ab7c5196b3c62067e58a5718a780d22264c",
  ),
  bassDrum: vsco(
    "VSCO 1 Percussion/drums/bass/bdrum3_fff_1.wav",
    "d4707c2858ab6fdc814815c7f8d9e0beab09c3a3a88f2a337720444291352ba4",
  ),
  concertDrum: vsco(
    "Percussion/BDrumNewhit_v7_rr2_Sum.wav",
    "fa4374b9ffdc3b9a3c85331ce96c447cf13e46d956cce9cfd9ba02801f71276f",
  ),
  greatDrum: vsco(
    "VSCO 1 Percussion/drums/other/ethnic/giant/mallet/EthnicLargeMallet_hit_ff_1.wav",
    "6c31f340ef3da62b99759ad2dadfded7e58086d3dc7b710eaaf7eb03d67db6d1",
  ),
  greatDrumSoft: vsco(
    "VSCO 1 Percussion/drums/other/ethnic/giant/mallet/EthnicLargeMallet_hit_f_1.wav",
    "c86d5c878870529a8cec65d101849c8b87daf80c0360bebe2842927c1dfb9da1",
  ),
  greatDrumSticks: vsco(
    "VSCO 1 Percussion/drums/other/ethnic/giant/sticks/EthnicLargeSticks_hit_fff_1.wav",
    "01d846d8c41744e6890cd5c5a3065bf0c8b4a29de290f8a8b46c184c24462bd4",
  ),
  crash: vsco(
    "VSCO 1 Percussion/varMetal/Cymbals/clash/crash_hit_fff_loose_2.wav",
    "1ab8c4ef5b4438a7e2c96816ffa938d0900db7f50743b04411d46fb6bbca7d66",
  ),
  crashWide: vsco(
    "VSCO 1 Percussion/varMetal/Cymbals/clash/crash_hit_fff_loose.wav",
    "0b34de3e32c5771df5625bd06837e557cdd020b193c87ae0ff33d42f65e0f3e4",
  ),
  crashTight: vsco(
    "VSCO 1 Percussion/varMetal/Cymbals/clash/crash_hit_ff_tight.wav",
    "ac2846a7e0b48fbfe282c52c0e5cf2331d7c26cd592437eaaa8e86d418346b1d",
  ),
  cymbal: vsco(
    "Percussion/susCymb1-hit_fff_rr1.wav",
    "993ceb041adaad19c88042e9d6e66707c30eda6e44a5a263d68bb4a3cdb2ca02",
  ),
  cymbalSwell: vsco(
    "Percussion/susCymb1-cresc-Short_v1.wav",
    "69be3ba323fffc6d012602274f61dfd40519ca9b908a1bfe0926bbd0dd526983",
  ),
  cymbalSwellLong: vsco(
    "Percussion/susCymb1-cresc-Median_v1.wav",
    "bb3b6b251b0b9dac23b7b0fae47aab84a70abbefa4a110b05c9f4ad733e70741",
  ),
  cymbalBell: vsco(
    "Percussion/susCymb1-hit-bell_fff.wav",
    "6be90461233ba1900c1c02118cc0d00b50d0d534596ec0ae2fe5bc1e0ce0e715",
  ),
  gong: vsco(
    "Percussion/gongHit_fff.wav",
    "998b27e21ee1639a73c1d71c8093e98cab4a10223640a59e8902ecfc557f74ac",
  ),
  anvil: vsco(
    "Percussion/Anvil_Hit1_v3_Sum.wav",
    "ac62de051bfb948a022bb2b06e785f0f62dadd8ef39a11a8d5304869a013945a",
  ),
  triangle: vsco(
    "Percussion/Triangle3-Hit_v2_rr1_Sum.wav",
    "c25a33345123c6fa0d0b7ccf725c62445df7713b0085abd8e016051ae20a09bb",
  ),
  triangleOther: vsco(
    "Percussion/Triangle3-Hit_v2_rr2_Sum.wav",
    "e5f73f0bceab31eafc85fd3bedb763c0579cbb4377bd573175af797d6833ca62",
  ),
  chimesUp: vsco(
    "VSCO 1 Percussion/varMetal/various/windchimes_fastAsc1.wav",
    "d10e39040e0a038d15409760b02892d7ce65c1879b8098d0a8dac92820688b49",
  ),
  chimesDown: vsco(
    "VSCO 1 Percussion/varMetal/various/windchimes_desc1.wav",
    "171d34ccb881e5ece4728faae4e5f25fb8aa30831180457a1dce74e7fbf00c1a",
  ),
  /** Seven coins on a wooden floor, by sethlind: https://freesound.org/s/264987/ */
  coins: {
    url: "https://huggingface.co/datasets/Fhrozen/FSD50k/resolve/main/clips/dev/264987.wav",
    sha256: "ec3a1c0c1c0b6b9e19cae37297c4f31b4ff800ea5b69b38538a5a7989a74bb53",
  },
} as const satisfies Record<string, { url: string; sha256: string }>
export type Source = keyof typeof sources

/** Reads the recordings from `folder`, fetching what is missing. A file that is not the one listed here is refused. */
export async function recordings(folder: string) {
  mkdirSync(folder, { recursive: true })
  const read = async ([name, { url, sha256 }]: [string, (typeof sources)[Source]]) => {
    const file = join(folder, `${sha256}.wav`)
    if (!existsSync(file)) {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${name}: ${response.status} from ${url}`)
      writeFileSync(file, new Uint8Array(await response.arrayBuffer()))
    }
    const bytes = readFileSync(file)
    const found = createHash("sha256").update(bytes).digest("hex")
    if (found !== sha256) throw new Error(`${name}: expected ${sha256}, got ${found}`)
    return [name, new Uint8Array(bytes)] as const
  }
  return Object.fromEntries(await Promise.all(Object.entries(sources).map(read))) as Record<
    Source,
    Uint8Array
  >
}
