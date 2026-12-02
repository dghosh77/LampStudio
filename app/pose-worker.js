// Classic worker: MediaPipe WASM loader uses importScripts.
let detector,handDetector;
onmessage=async({data})=>{
 if(data.type==='init'){
  try{
   const {FilesetResolver,PoseLandmarker,HandLandmarker}=await import('./vendor/mediapipe/vision_bundle.mjs');
   const files=await FilesetResolver.forVisionTasks(new URL('./vendor/mediapipe/wasm/',self.location.href).href);
   detector=await PoseLandmarker.createFromOptions(files,{baseOptions:{modelAssetPath:new URL('./vendor/mediapipe/pose_landmarker_lite.task',self.location.href).href,delegate:'CPU'},runningMode:'VIDEO',numPoses:1,minPoseDetectionConfidence:.55,minPosePresenceConfidence:.55,minTrackingConfidence:.55});
   handDetector=await HandLandmarker.createFromOptions(files,{baseOptions:{modelAssetPath:new URL('./vendor/mediapipe/hand_landmarker.task',self.location.href).href,delegate:'CPU'},runningMode:'VIDEO',numHands:1,minHandDetectionConfidence:.55,minHandPresenceConfidence:.55,minTrackingConfidence:.55});
   postMessage({type:'ready'});
  }catch(error){postMessage({type:'error',message:error.message});}
 }else if(data.type==='frame'){
  try {
   const result = detector.detectForVideo(data.bitmap, data.timestamp);
   const hand = data.fingers ? handDetector.detectForVideo(data.bitmap, data.timestamp) : null;
   postMessage({type:'pose',poses:result.landmarks,handWorldPoints:hand?.worldLandmarks||[],handPoints:hand?.landmarks||[],timestamp:data.timestamp});
  }
  catch(error){postMessage({type:'error',message:error.message});}
  finally{data.bitmap.close();}
 }
};
